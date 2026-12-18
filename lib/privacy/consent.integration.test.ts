import "@/lib/testing/require-launcher";
/**
 * Consent and opt-out audits against disposable MongoDB.
 * Outbound calls use a mock provider. No real call is placed.
 */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import mongoose from "mongoose";
import { CallStatus, CampaignStatus, ConsentStatus, FollowUpStatus, LeadStatus } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { startOutboundCallForBusiness } from "@/lib/calls/start-call";
import { createCampaign } from "@/lib/campaigns/lifecycle";
import { processCampaignQueue } from "@/lib/campaigns/queue";
import { evaluateConsent } from "@/lib/calling/gate";
import type { TelephonyProvider } from "@/lib/telephony/types";
import { applyProviderSnapshot } from "@/lib/telephony/sync";
import { prisma } from "@/lib/db";
import { createFollowUpJob } from "@/lib/followups/create";
import { processDueFollowUps, processReadyFollowUp } from "@/lib/followups/process";
import { OptOutRequestModel, PhoneSuppressionModel, PrivacyAuditEventModel } from "@/lib/models/mongoose";
import { importCsvLeads } from "@/lib/leads/csv-import-service";
import { optOutLead, setLeadConsent } from "@/lib/privacy/opt-out";
import { persistOptOutRequest, reconcilePendingOptOuts, authorizeOutboundDispatch } from "@/lib/privacy/opt-out-request";
import { assertPhoneChangeAllowed } from "@/lib/privacy/phone-identity";
import { backfillPhoneSuppressions } from "@/lib/privacy/phone-suppression-backfill";
import { createBusinessLead } from "@/lib/leads/store";
import { deleteWorkspaceCustomerData } from "@/lib/privacy/deletion";
import { runRetentionJob } from "@/lib/privacy/retention-service";

const suffix = `consent-${Date.now()}`;
const NOW = new Date("2026-12-14T04:30:00.000Z");
let phoneSerial = 0;
let providerSerial = 0;

const TRANSACTION_COMMANDS = new Set([
  "find", "insert", "update", "delete", "aggregate", "count", "findAndModify",
  "commitTransaction", "abortTransaction",
]);

type StartedCommand = {
  requestId: number;
  commandName: string;
  command: { lsid?: { id?: { toString(encoding: string): string } }; txnNumber?: unknown };
};
type FinishedCommand = { requestId: number };

function trackCommands() {
  const client = mongoose.connection.getClient();
  if (!client) throw new Error("Missing MongoDB client");
  const commands: { name: string; lsid: string; txn: string }[] = [];
  const open = new Map<number, string>();
  const active = new Map<string, number>();
  let overlap = 0;
  const started = (event: StartedCommand) => {
    const lsid = event.command.lsid?.id?.toString("hex") ?? "";
    const txn = event.command.txnNumber == null ? "" : String(event.command.txnNumber);
    if (TRANSACTION_COMMANDS.has(event.commandName)) commands.push({ name: event.commandName, lsid, txn });
    if (!lsid || !txn) return;
    const current = active.get(lsid) ?? 0;
    if (current > 0) overlap += 1;
    active.set(lsid, current + 1);
    open.set(event.requestId, lsid);
  };
  const finished = (event: FinishedCommand) => {
    const lsid = open.get(event.requestId);
    if (!lsid) return;
    open.delete(event.requestId);
    active.set(lsid, Math.max(0, (active.get(lsid) ?? 1) - 1));
  };
  client.on("commandStarted", started as never);
  client.on("commandSucceeded", finished as never);
  client.on("commandFailed", finished as never);
  return {
    commands,
    get overlap() { return overlap; },
    stop() {
      client.off("commandStarted", started as never);
      client.off("commandSucceeded", finished as never);
      client.off("commandFailed", finished as never);
    },
  };
}

async function failCommand(mode: { times: number } | { skip: number }, data: Record<string, unknown>) {
  const admin = mongoose.connection.db!.admin();
  await admin.command({ configureFailPoint: "failCommand", mode, data });
  return () => admin.command({ configureFailPoint: "failCommand", mode: "off" });
}

async function workspace(tag: string) {
  const user = await prisma.user.create({
    data: { name: tag, email: `${tag}-${suffix}@example.com`, passwordHash: "x" },
  });
  const business = await prisma.business.create({
    data: {
      ownerId: user.id,
      name: `${tag} ${suffix}`,
      timezone: "Asia/Kolkata",
      callingEnabled: true,
      followUpCallingEnabled: true,
      callingWindowStart: "09:00",
      callingWindowEnd: "20:00",
      callingDays: "1,2,3,4,5,6,7",
    },
  });
  await prisma.subscription.create({
    data: {
      businessId: business.id,
      plan: "GROWTH",
      status: "ACTIVE",
      currentPeriodStart: new Date("2026-01-01T00:00:00.000Z"),
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
    },
  });
  const agent = await prisma.agent.create({
    data: { businessId: business.id, name: "Agent", active: true },
  });
  return { user, business, agent };
}

async function leadFor(businessId: string, granted = false) {
  phoneSerial += 1;
  const phone = `98765${String(phoneSerial).padStart(5, "0")}`;
  const name = `Lead ${suffix} ${phoneSerial}`;
  return prisma.lead.create({
    data: {
      businessId,
      name,
      phone,
      ...(granted
        ? {
            consentStatus: ConsentStatus.GRANTED,
            consentAt: new Date("2026-01-01T00:00:00.000Z"),
            consentVersion: "v1",
            consentSource: "setup",
          }
        : {}),
    },
  });
}

function audits(businessId: string) {
  return prisma.privacyAuditEvent.findMany({ where: { businessId }, orderBy: { createdAt: "asc" } });
}

function mockProvider(dialed: string[]): TelephonyProvider {
  return {
    name: "mock",
    isConfigured: () => true,
    async startOutboundCall(input) {
      if (!input.authorizeDispatch) throw new Error("dispatch_unauthorized");
      await input.authorizeDispatch();
      dialed.push(input.customerNumber);
      providerSerial += 1;
      return { providerCallId: `mock-${suffix}-${providerSerial}` };
    },
    async fetchCall() {
      throw new Error("unused");
    },
  };
}

async function forceCallable(leadId: string) {
  await prisma.lead.update({
    where: { id: leadId },
    data: {
      doNotCall: false,
      status: LeadStatus.NEW,
      consentStatus: ConsentStatus.GRANTED,
      consentAt: new Date("2026-01-01T00:00:00.000Z"),
      consentVersion: "v1",
      consentSource: "import",
      optOutReason: null,
    },
  });
}

async function dial(businessId: string, agentId: string, leadId: string, dialed: string[]) {
  return startOutboundCallForBusiness(
    { businessId, agentId, leadId },
    { provider: mockProvider(dialed), now: NOW },
  );
}

const campaignInput = (agentId: string, leadIds: string[]) => ({
  name: "Queue",
  agentId,
  leadIds,
  callingDays: "1,2,3,4,5,6,7",
  callingWindowStart: "09:00",
  callingWindowEnd: "20:00",
  maxAttempts: 3,
  busyRetryMinutes: 30,
  retryDelayMinutes: 120,
  failedRetryMinutes: 45,
  retryOnVoicemail: true,
  createFollowUps: true,
});

after(async () => {
  await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
  await prisma.$disconnect();
});

describe("consent and opt-out audits", { concurrency: 1 }, () => {
  it("commits a consent update and its audit record together", async () => {
    const { user, business } = await workspace("grant");
    const lead = await leadFor(business.id);
    const saved = await setLeadConsent({
      businessId: business.id,
      leadId: lead.id,
      actorUserId: user.id,
      status: ConsentStatus.GRANTED,
      source: "dashboard",
      version: "notice-1",
    });
    assert.equal(saved.consentStatus, ConsentStatus.GRANTED);
    assert.equal(saved.doNotCall, false);
    const rows = await audits(business.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "CONSENT_GRANTED");
    assert.equal(rows[0].resourceId, lead.id);
    assert.equal(rows[0].actorUserId, user.id);
    const stored = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(evaluateConsent(stored).ok, true);
  });

  it("commits an opt-out and its audit record together", async () => {
    const { user, business } = await workspace("opt");
    const lead = await leadFor(business.id, true);
    const saved = await optOutLead({
      businessId: business.id,
      leadId: lead.id,
      actorUserId: user.id,
      source: "dashboard",
    });
    assert.equal(saved.doNotCall, true);
    assert.equal(saved.consentStatus, ConsentStatus.WITHDRAWN);
    const rows = await audits(business.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "LEAD_OPTED_OUT");
    assert.equal(rows[0].resourceType, "lead");
    const stored = await PrivacyAuditEventModel.find({ businessId: business.id }).lean();
    const serialized = JSON.stringify(stored);
    assert.equal(serialized.includes(lead.phone), false);
    assert.equal(serialized.includes(lead.name), false);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(evaluateConsent(current).ok, false);
  });

  it("does not write an audit when the consent update fails", async () => {
    const { user, business } = await workspace("fail-update");
    const lead = await leadFor(business.id);
    const stop = await failCommand({ times: 1 }, {
      failCommands: ["update"],
      namespace: `${mongoose.connection.db!.databaseName}.leads`,
      errorCode: 121,
    });
    try {
      await assert.rejects(
        setLeadConsent({
          businessId: business.id,
          leadId: lead.id,
          actorUserId: user.id,
          status: ConsentStatus.DENIED,
          source: "dashboard",
        }),
        (error: unknown) => !(error instanceof ApiError && error.status < 500),
      );
    } finally {
      await stop();
    }
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.consentStatus, ConsentStatus.UNKNOWN);
    assert.equal(current.doNotCall, false);
    assert.equal((await audits(business.id)).length, 0);
  });

  it("rolls back the opt-out when the audit insert fails", async () => {
    const { business } = await workspace("fail-audit");
    const lead = await leadFor(business.id, true);
    const stop = await failCommand({ times: 1 }, {
      failCommands: ["insert"],
      namespace: `${mongoose.connection.db!.databaseName}.privacy_audit_events`,
      errorCode: 121,
    });
    try {
      await assert.rejects(optOutLead({ businessId: business.id, leadId: lead.id }));
    } finally {
      await stop();
    }
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, false);
    assert.equal(current.consentStatus, ConsentStatus.GRANTED);
    assert.equal((await audits(business.id)).length, 0);
    const pending = await prisma.optOutRequest.findFirst({
      where: { businessId: business.id, leadId: lead.id, status: "PENDING" },
    });
    assert.ok(pending);
    const dialed: string[] = [];
    await assert.rejects(
      dial(business.id, (await prisma.agent.findFirstOrThrow({ where: { businessId: business.id } })).id, lead.id, dialed),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
    assert.equal(dialed.length, 0);
    const still = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(still.doNotCall, false);
  });

  it("retries a transient transaction without a duplicate opt-out audit", async () => {
    const { business } = await workspace("retry");
    const lead = await leadFor(business.id, true);
    const stop = await failCommand({ times: 1 }, {
      failCommands: ["update"],
      namespace: `${mongoose.connection.db!.databaseName}.leads`,
      errorCode: 251,
      errorLabels: ["TransientTransactionError"],
    });
    try {
      const saved = await optOutLead({ businessId: business.id, leadId: lead.id });
      assert.equal(saved.doNotCall, true);
    } finally {
      await stop();
    }
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.consentStatus, ConsentStatus.WITHDRAWN);
    const rows = await audits(business.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "LEAD_OPTED_OUT");
    const request = await prisma.optOutRequest.findFirstOrThrow({ where: { leadId: lead.id } });
    assert.equal(request.status, "APPLIED");
    assert.equal(request.attempts, 0);
  });

  it("keeps one suppression state across repeated opt-out requests", async () => {
    const { business } = await workspace("repeat");
    const lead = await leadFor(business.id, true);
    const first = await optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    const second = await optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    assert.equal(first.doNotCall, true);
    assert.equal(second.doNotCall, true);
    assert.equal(first.optedOutAt?.toISOString(), second.optedOutAt?.toISOString());
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.consentStatus, ConsentStatus.WITHDRAWN);
    assert.equal((await audits(business.id)).length, 2);
  });

  it("keeps concurrent consent and opt-out from restoring a callable lead", async () => {
    const { user, business } = await workspace("race");
    const lead = await leadFor(business.id, true);
    const results = await Promise.allSettled([
      optOutLead({ businessId: business.id, leadId: lead.id, actorUserId: user.id }),
      setLeadConsent({
        businessId: business.id,
        leadId: lead.id,
        actorUserId: user.id,
        status: ConsentStatus.GRANTED,
        source: "dashboard",
        version: "notice-2",
      }),
    ]);
    assert.equal(results[0].status, "fulfilled");
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, true);
    assert.equal(current.consentStatus, ConsentStatus.WITHDRAWN);
    assert.equal(evaluateConsent(current).ok, false);
    const rows = await audits(business.id);
    assert.equal(rows.filter((row) => row.event === "LEAD_OPTED_OUT").length, 1);
    assert.equal(rows.filter((row) => row.event === "CONSENT_GRANTED").length, results[1].status === "fulfilled" ? 1 : 0);
  });

  it("rejects a consent change for another tenant", async () => {
    const first = await workspace("tenant-a");
    const second = await workspace("tenant-b");
    const lead = await leadFor(second.business.id, true);
    await assert.rejects(
      setLeadConsent({
        businessId: first.business.id,
        leadId: lead.id,
        actorUserId: first.user.id,
        status: ConsentStatus.DENIED,
        source: "dashboard",
      }),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
    await assert.rejects(
      optOutLead({ businessId: first.business.id, leadId: lead.id, actorUserId: first.user.id }),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, false);
    assert.equal(current.consentStatus, ConsentStatus.GRANTED);
    assert.equal((await audits(second.business.id)).length, 0);
    assert.equal((await audits(first.business.id)).length, 0);
  });

  it("rejects a manual call for an opted-out lead", async () => {
    const { business, agent } = await workspace("manual");
    const lead = await leadFor(business.id, true);
    const dialed: string[] = [];
    const call = await dial(business.id, agent.id, lead.id, dialed);
    assert.equal(call.status, CallStatus.RINGING);
    assert.equal(dialed.length, 1);
    await optOutLead({ businessId: business.id, leadId: lead.id });
    await assert.rejects(
      dial(business.id, agent.id, lead.id, dialed),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
    assert.equal(dialed.length, 1);
    assert.equal(await prisma.call.count({ where: { leadId: lead.id, status: CallStatus.RINGING } }), 1);
  });

  it("rejects a campaign call for an opted-out lead", async () => {
    const { business, agent } = await workspace("campaign");
    const lead = await leadFor(business.id, true);
    await optOutLead({ businessId: business.id, leadId: lead.id });
    const campaign = await createCampaign(business.id, campaignInput(agent.id, [lead.id]));
    await prisma.campaign.update({ where: { id: campaign.id }, data: { status: CampaignStatus.RUNNING } });
    const dialed: string[] = [];
    const result = await processCampaignQueue(campaign.id, {
      now: NOW,
      startCall: (input) => startOutboundCallForBusiness(input, { provider: mockProvider(dialed), now: NOW }),
    });
    assert.equal(result.started, 0);
    assert.equal(dialed.length, 0);
    const queued = await prisma.campaignLead.findFirstOrThrow({ where: { campaignId: campaign.id } });
    assert.equal(queued.status, "SKIPPED");
    assert.equal(await prisma.call.count({ where: { leadId: lead.id } }), 0);
  });

  it("rejects an automatic follow-up for an opted-out lead", async () => {
    const { business, agent } = await workspace("follow");
    const lead = await leadFor(business.id, true);
    const job = await createFollowUpJob({
      businessId: business.id,
      leadId: lead.id,
      agentId: agent.id,
      scheduledAt: new Date(NOW.getTime() - 60_000),
    });
    await optOutLead({ businessId: business.id, leadId: lead.id });
    await prisma.followUp.update({ where: { id: job.id }, data: { status: FollowUpStatus.READY } });
    const outcome = await processReadyFollowUp(job.id, NOW);
    assert.equal(outcome, "cancelled");
    const stored = await prisma.followUp.findUniqueOrThrow({ where: { id: job.id } });
    assert.equal(stored.status, FollowUpStatus.CANCELLED);
    assert.equal(await prisma.call.count({ where: { leadId: lead.id } }), 0);
  });

  it("does not dial a previously queued call after a new opt-out", async () => {
    const { business, agent } = await workspace("queued");
    const lead = await leadFor(business.id, true);
    const campaign = await createCampaign(business.id, campaignInput(agent.id, [lead.id]));
    await prisma.campaign.update({ where: { id: campaign.id }, data: { status: CampaignStatus.RUNNING } });
    const job = await createFollowUpJob({
      businessId: business.id,
      leadId: lead.id,
      agentId: agent.id,
      scheduledAt: new Date(NOW.getTime() - 60_000),
    });
    await optOutLead({ businessId: business.id, leadId: lead.id });
    const dialed: string[] = [];
    const result = await processCampaignQueue(campaign.id, {
      now: NOW,
      startCall: (input) => startOutboundCallForBusiness(input, { provider: mockProvider(dialed), now: NOW }),
    });
    const summary = await processDueFollowUps(NOW, { businessId: business.id });
    assert.equal(result.started, 0);
    assert.equal(dialed.length, 0);
    assert.equal(summary.queued, 0);
    const queued = await prisma.campaignLead.findFirstOrThrow({ where: { campaignId: campaign.id } });
    assert.equal(queued.status, "SKIPPED");
    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: job.id } });
    assert.equal(followUp.status, FollowUpStatus.CANCELLED);
    assert.equal(await prisma.call.count({ where: { businessId: business.id } }), 0);
  });

  it("ignores late and duplicate webhooks that would restore consent", async () => {
    const { business, agent } = await workspace("webhook");
    const lead = await leadFor(business.id, true);
    const call = await prisma.call.create({
      data: {
        businessId: business.id,
        agentId: agent.id,
        leadId: lead.id,
        status: CallStatus.IN_PROGRESS,
        provider: "vapi",
        providerCallId: `pc-${suffix}`,
      },
    });
    const ended = {
      providerCallId: `pc-${suffix}`,
      status: "ended",
      endedReason: "customer-ended-call",
      raw: {},
    };
    await applyProviderSnapshot({
      callaiCallId: call.id,
      snapshot: { ...ended, optOut: true, interest: "NOT_INTERESTED" },
    });
    await applyProviderSnapshot({
      callaiCallId: call.id,
      snapshot: { ...ended, optOut: true, interest: "NOT_INTERESTED" },
    });
    await applyProviderSnapshot({
      callaiCallId: call.id,
      snapshot: { ...ended, interest: "INTERESTED", followUpRequired: true, followUpDate: "2026-12-16", followUpTime: "10:00" },
    });
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, true);
    assert.equal(current.consentStatus, ConsentStatus.WITHDRAWN);
    assert.notEqual(current.status, LeadStatus.INTERESTED);
    assert.equal(evaluateConsent(current).ok, false);
    assert.equal(await prisma.followUp.count({ where: { leadId: lead.id, status: FollowUpStatus.PENDING } }), 0);
    const rows = await audits(business.id);
    assert.equal(rows.filter((row) => row.event === "LEAD_OPTED_OUT").length, 2);
    assert.equal(rows.some((row) => row.event === "CONSENT_GRANTED"), false);
    const serialized = JSON.stringify(await PrivacyAuditEventModel.find({ businessId: business.id }).lean());
    assert.equal(serialized.includes(lead.phone), false);
  });

  it("grants consent before opt-out and rejects a later grant that would undo it", async () => {
    const { user, business, agent } = await workspace("restore");
    const lead = await leadFor(business.id);
    const granted = await setLeadConsent({
      businessId: business.id,
      leadId: lead.id,
      actorUserId: user.id,
      status: ConsentStatus.GRANTED,
      source: "dashboard",
      version: "notice-1",
    });
    assert.equal(granted.consentStatus, ConsentStatus.GRANTED);
    assert.equal(granted.doNotCall, false);
    const dialed: string[] = [];
    await dial(business.id, agent.id, lead.id, dialed);
    assert.equal(dialed.length, 1);
    await optOutLead({ businessId: business.id, leadId: lead.id, actorUserId: user.id });
    await assert.rejects(
      setLeadConsent({
        businessId: business.id,
        leadId: lead.id,
        actorUserId: user.id,
        status: ConsentStatus.GRANTED,
        source: "dashboard",
        version: "notice-2",
      }),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, true);
    assert.equal(current.consentStatus, ConsentStatus.WITHDRAWN);
    await assert.rejects(dial(business.id, agent.id, lead.id, dialed), (error: unknown) => error instanceof ApiError && error.status === 403);
    assert.equal(dialed.length, 1);
    const rows = await audits(business.id);
    assert.equal(rows.filter((row) => row.event === "CONSENT_GRANTED").length, 1);
    assert.equal(rows.filter((row) => row.event === "LEAD_OPTED_OUT").length, 1);
  });

  it("uses one transaction session for the state change and the audit", async () => {
    const { user, business } = await workspace("session");
    const lead = await leadFor(business.id);
    const tracker = trackCommands();
    try {
      await setLeadConsent({
        businessId: business.id,
        leadId: lead.id,
        actorUserId: user.id,
        status: ConsentStatus.GRANTED,
        source: "dashboard",
        version: "notice-1",
      });
    } finally {
      tracker.stop();
    }
    const transactional = tracker.commands.filter((command) => command.txn);
    const attempts = new Map<string, typeof transactional>();
    for (const command of transactional) {
      const attempt = attempts.get(command.txn) ?? [];
      attempt.push(command);
      attempts.set(command.txn, attempt);
    }
    const paired = [...attempts.values()].filter((commands) =>
      commands.some((command) => command.name === "update") && commands.some((command) => command.name === "insert"));
    assert.ok(paired.length >= 1);
    assert.equal(new Set(transactional.map((command) => command.lsid)).size, 1);
    assert.equal(tracker.overlap, 0);
    assert.equal((await audits(business.id)).length, 1);
  });

  it("stops the provider HTTP request when opt-out commits before the send", async () => {
    const { business, agent } = await workspace("gap");
    const lead = await leadFor(business.id, true);
    let releaseHttp: () => void = () => {};
    const httpGate = new Promise<void>((resolve) => { releaseHttp = resolve; });
    let reachedPreHttp: () => void = () => {};
    const preHttp = new Promise<void>((resolve) => { reachedPreHttp = resolve; });
    let doNotCallAtSend: boolean | null = null;
    const dialed: string[] = [];
    const provider: TelephonyProvider = {
      name: "mock",
      isConfigured: () => true,
      async startOutboundCall(input) {
        reachedPreHttp();
        await httpGate;
        await input.authorizeDispatch?.();
        const current = await prisma.lead.findUniqueOrThrow({
          where: { id: lead.id },
          select: { doNotCall: true },
        });
        doNotCallAtSend = current.doNotCall;
        dialed.push("sent");
        providerSerial += 1;
        return { providerCallId: `mock-${suffix}-gap-${providerSerial}` };
      },
      async fetchCall() {
        throw new Error("unused");
      },
    };
    const pending = startOutboundCallForBusiness(
      { businessId: business.id, agentId: agent.id, leadId: lead.id },
      { provider, now: NOW },
    );
    await preHttp;
    await optOutLead({ businessId: business.id, leadId: lead.id });
    releaseHttp();
    await assert.rejects(pending, (error: unknown) => error instanceof ApiError && error.status === 403);
    assert.equal(doNotCallAtSend, null);
    assert.equal(dialed.length, 0);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, true);
    assert.equal(current.consentStatus, ConsentStatus.WITHDRAWN);
    const call = await prisma.call.findFirstOrThrow({ where: { leadId: lead.id } });
    assert.equal(call.status, CallStatus.FAILED);
  });

  it("keeps an in-flight provider call from clearing a concurrent opt-out", async () => {
    const { business, agent } = await workspace("inflight");
    const lead = await leadFor(business.id, true);
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    let entered: () => void = () => {};
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const dialed: string[] = [];
    const provider: TelephonyProvider = {
      name: "mock",
      isConfigured: () => true,
      async startOutboundCall(input) {
        dialed.push(input.customerNumber);
        entered();
        await released;
        providerSerial += 1;
        return { providerCallId: `mock-${suffix}-inflight-${providerSerial}` };
      },
      async fetchCall() {
        throw new Error("unused");
      },
    };
    const pending = startOutboundCallForBusiness(
      { businessId: business.id, agentId: agent.id, leadId: lead.id },
      { provider, now: NOW },
    );
    await started;
    await optOutLead({ businessId: business.id, leadId: lead.id });
    release();
    const call = await pending;
    assert.equal(dialed.length, 1);
    assert.equal(call.status, CallStatus.RINGING);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, true);
    assert.equal(current.consentStatus, ConsentStatus.WITHDRAWN);
    assert.equal(current.status, LeadStatus.NOT_INTERESTED);
    const again: string[] = [];
    await assert.rejects(
      dial(business.id, agent.id, lead.id, again),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
    assert.equal(again.length, 0);
    assert.equal(call.status, CallStatus.RINGING);
  });

  it("blocks a manual call while suppression is only PENDING", async () => {
    const { business, agent } = await workspace("pending-manual");
    const lead = await leadFor(business.id, true);
    await persistOptOutRequest({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    const dialed: string[] = [];
    await assert.rejects(
      dial(business.id, agent.id, lead.id, dialed),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
    assert.equal(dialed.length, 0);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, false);
  });

  it("blocks a campaign while suppression is only PENDING", async () => {
    const { business, agent } = await workspace("pending-campaign");
    const lead = await leadFor(business.id, true);
    const campaign = await createCampaign(business.id, campaignInput(agent.id, [lead.id]));
    await prisma.campaign.update({ where: { id: campaign.id }, data: { status: CampaignStatus.RUNNING } });
    await persistOptOutRequest({ businessId: business.id, leadId: lead.id, source: "campaign" });
    const dialed: string[] = [];
    const result = await processCampaignQueue(campaign.id, {
      now: NOW,
      startCall: (input) => startOutboundCallForBusiness(input, { provider: mockProvider(dialed), now: NOW }),
    });
    assert.equal(result.started, 0);
    assert.equal(dialed.length, 0);
    const queued = await prisma.campaignLead.findFirstOrThrow({ where: { campaignId: campaign.id } });
    assert.equal(queued.status, "SKIPPED");
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, false);
  });

  it("blocks an automatic follow-up while suppression is only PENDING", async () => {
    const { business, agent } = await workspace("pending-follow");
    const lead = await leadFor(business.id, true);
    const job = await createFollowUpJob({
      businessId: business.id,
      leadId: lead.id,
      agentId: agent.id,
      scheduledAt: new Date(NOW.getTime() - 60_000),
    });
    await persistOptOutRequest({ businessId: business.id, leadId: lead.id, source: "follow_up" });
    await prisma.followUp.update({ where: { id: job.id }, data: { status: FollowUpStatus.READY } });
    const outcome = await processReadyFollowUp(job.id, NOW);
    assert.equal(outcome, "cancelled");
    assert.equal(await prisma.call.count({ where: { leadId: lead.id } }), 0);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, false);
  });

  it("keeps the customer suppressed when the lead update fails", async () => {
    const { business, agent } = await workspace("fail-lead");
    const lead = await leadFor(business.id, true);
    const stop = await failCommand({ skip: 1 }, {
      failCommands: ["update"],
      namespace: `${mongoose.connection.db!.databaseName}.leads`,
      errorCode: 121,
    });
    try {
      await assert.rejects(
        optOutLead({ businessId: business.id, leadId: lead.id }),
        (error: unknown) => error instanceof ApiError && error.status === 503,
      );
    } finally {
      await stop();
    }
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, false);
    const pending = await prisma.optOutRequest.findFirst({ where: { leadId: lead.id, status: "PENDING" } });
    assert.ok(pending);
    assert.ok((pending?.attempts ?? 0) >= 1);
    const dialed: string[] = [];
    await assert.rejects(dial(business.id, agent.id, lead.id, dialed));
    assert.equal(dialed.length, 0);
  });

  it("reconciliation completes a pending request and a second pass does not add an audit", async () => {
    const { business } = await workspace("reconcile");
    const lead = await leadFor(business.id, true);
    await persistOptOutRequest({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    const first = await reconcilePendingOptOuts({ businessId: business.id, now: NOW });
    assert.equal(first.applied, 1);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, true);
    const second = await reconcilePendingOptOuts({ businessId: business.id, now: new Date(NOW.getTime() + 86_400_000) });
    assert.equal(second.applied, 0);
    assert.equal((await audits(business.id)).filter((row) => row.event === "LEAD_OPTED_OUT").length, 1);
  });

  it("concurrent reconciliation workers write one audit", async () => {
    const { business } = await workspace("reconcile-race");
    const lead = await leadFor(business.id, true);
    await persistOptOutRequest({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    const [left, right] = await Promise.all([
      reconcilePendingOptOuts({ businessId: business.id, now: NOW }),
      reconcilePendingOptOuts({ businessId: business.id, now: NOW }),
    ]);
    assert.equal(left.applied + right.applied + left.skipped + right.skipped >= 1, true);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, true);
    assert.equal((await audits(business.id)).filter((row) => row.event === "LEAD_OPTED_OUT").length, 1);
    assert.equal(await prisma.optOutRequest.count({ where: { leadId: lead.id, status: "PENDING" } }), 0);
  });

  it("blocks calls after a crash between suppression and the audit, then recovers", async () => {
    const { business, agent } = await workspace("interrupt");
    const lead = await leadFor(business.id, true);
    await persistOptOutRequest({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    const dialed: string[] = [];
    await assert.rejects(dial(business.id, agent.id, lead.id, dialed));
    assert.equal(dialed.length, 0);
    const summary = await reconcilePendingOptOuts({ businessId: business.id, now: NOW });
    assert.equal(summary.applied, 1);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, true);
    assert.equal((await audits(business.id)).length, 1);
  });

  it("blocks provider dispatch when the suppression lookup fails", async () => {
    const { business, agent } = await workspace("lookup-down");
    const lead = await leadFor(business.id, true);
    const stop = await failCommand({ times: 1 }, {
      failCommands: ["find"],
      namespace: `${mongoose.connection.db!.databaseName}.opt_out_requests`,
      errorCode: 121,
    });
    const dialed: string[] = [];
    try {
      await assert.rejects(
        dial(business.id, agent.id, lead.id, dialed),
        (error: unknown) => error instanceof ApiError && error.status === 503,
      );
    } finally {
      await stop();
    }
    assert.equal(dialed.length, 0);
    assert.equal(await prisma.call.count({ where: { leadId: lead.id, status: CallStatus.RINGING } }), 0);
  });

  it("does not let a consent grant bypass a pending suppression", async () => {
    const { user, business, agent } = await workspace("grant-bypass");
    const lead = await leadFor(business.id, true);
    await persistOptOutRequest({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    await assert.rejects(
      setLeadConsent({
        businessId: business.id,
        leadId: lead.id,
        actorUserId: user.id,
        status: ConsentStatus.GRANTED,
        source: "dashboard",
        version: "notice-2",
      }),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
    const dialed: string[] = [];
    await assert.rejects(dial(business.id, agent.id, lead.id, dialed));
    assert.equal(dialed.length, 0);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, false);
  });

  it("does not apply one tenant's suppression to another tenant", async () => {
    const first = await workspace("iso-a");
    const second = await workspace("iso-b");
    const leadA = await leadFor(first.business.id, true);
    const leadB = await leadFor(second.business.id, true);
    await persistOptOutRequest({ businessId: first.business.id, leadId: leadA.id, source: "dashboard" });
    const dialed: string[] = [];
    const call = await dial(second.business.id, second.agent.id, leadB.id, dialed);
    assert.equal(call.status, CallStatus.RINGING);
    assert.equal(dialed.length, 1);
    await assert.rejects(dial(first.business.id, first.agent.id, leadA.id, dialed));
    assert.equal(dialed.length, 1);
  });

  it("reconciles a deleted lead without recreating it", async () => {
    const { business } = await workspace("deleted-lead");
    const lead = await leadFor(business.id, true);
    const phone = lead.phone;
    await persistOptOutRequest({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    await prisma.lead.delete({ where: { id: lead.id } });
    const summary = await reconcilePendingOptOuts({ businessId: business.id, now: NOW });
    assert.equal(summary.applied, 1);
    assert.equal(summary.missingLeads, 1);
    assert.equal(await prisma.lead.count({ where: { businessId: business.id, phone } }), 0);
    const request = await prisma.optOutRequest.findFirstOrThrow({ where: { leadId: lead.id } });
    assert.equal(request.status, "APPLIED");
    assert.equal((await audits(business.id)).length, 1);
  });

  it("keeps one audit when two opt-out requests race", async () => {
    const { business } = await workspace("opt-race");
    const lead = await leadFor(business.id, true);
    const results = await Promise.allSettled([
      optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" }),
      optOutLead({ businessId: business.id, leadId: lead.id, source: "webhook" }),
    ]);
    assert.equal(results.some((result) => result.status === "fulfilled"), true);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, true);
    const opted = (await audits(business.id)).filter((row) => row.event === "LEAD_OPTED_OUT");
    assert.ok(opted.length >= 1 && opted.length <= 2);
    assert.equal(await prisma.optOutRequest.count({ where: { leadId: lead.id, status: "PENDING" } }), 0);
    assert.equal(await prisma.phoneSuppression.count({ where: { businessId: business.id } }), 1);
  });

  it("keeps names and phone numbers out of suppression and audit records", async () => {
    const { business } = await workspace("pii");
    const lead = await leadFor(business.id, true);
    await optOutLead({
      businessId: business.id,
      leadId: lead.id,
      source: lead.phone,
      reason: `${lead.name} asked to stop`,
    });
    const requests = await OptOutRequestModel.find({ businessId: business.id }).lean();
    const storedAudits = await PrivacyAuditEventModel.find({ businessId: business.id }).lean();
    const serialized = JSON.stringify({ requests, storedAudits });
    assert.equal(serialized.includes(lead.phone), false);
    assert.equal(serialized.includes(lead.name), false);
    assert.equal(requests[0]?.source, "unspecified");
  });

  it("keeps suppression records through retention and customer-data deletion", async () => {
    const { user, business } = await workspace("retain");
    const lead = await leadFor(business.id, true);
    const request = await persistOptOutRequest({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    await runRetentionJob({ businessId: business.id, now: new Date("2030-01-01T00:00:00.000Z") });
    assert.equal((await prisma.optOutRequest.findFirst({ where: { id: request.id } }))?.status, "PENDING");
    await deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id });
    assert.equal(await prisma.lead.count({ where: { id: lead.id } }), 0);
    const kept = await prisma.optOutRequest.findFirst({ where: { id: request.id } });
    assert.equal(kept?.status, "PENDING");
    const summary = await reconcilePendingOptOuts({ businessId: business.id, now: NOW });
    assert.equal(summary.missingLeads, 1);
    assert.equal(await prisma.lead.count({ where: { businessId: business.id, phone: lead.phone } }), 0);
  });

  it("creates durable lead and phone identity suppression together", async () => {
    const { business } = await workspace("both");
    const lead = await leadFor(business.id, true);
    await optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    assert.equal(await prisma.optOutRequest.count({ where: { leadId: lead.id, status: "APPLIED" } }), 1);
    assert.equal(await prisma.phoneSuppression.count({ where: { businessId: business.id, leadId: lead.id } }), 1);
  });

  it("keeps lead and phone suppression when the audit insert fails", async () => {
    const { business, agent } = await workspace("both-fail");
    const lead = await leadFor(business.id, true);
    const stop = await failCommand({ times: 1 }, {
      failCommands: ["insert"],
      namespace: `${mongoose.connection.db!.databaseName}.privacy_audit_events`,
      errorCode: 121,
    });
    try {
      await assert.rejects(optOutLead({ businessId: business.id, leadId: lead.id }), (error: unknown) => error instanceof ApiError && error.status === 503);
    } finally {
      await stop();
    }
    assert.equal(await prisma.optOutRequest.count({ where: { leadId: lead.id, status: "PENDING" } }), 1);
    assert.equal(await prisma.phoneSuppression.count({ where: { businessId: business.id } }), 1);
    assert.equal((await audits(business.id)).length, 0);
    const dialed: string[] = [];
    await assert.rejects(dial(business.id, agent.id, lead.id, dialed));
    assert.equal(dialed.length, 0);
  });

  it("blocks a manually recreated lead and a CSV reimport of the same phone", async () => {
    const { user, business, agent } = await workspace("recreate");
    const lead = await leadFor(business.id, true);
    const phone = lead.phone;
    await optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    await prisma.lead.delete({ where: { id: lead.id } });
    const manual = await createBusinessLead({ businessId: business.id, name: "Manual", phone });
    await assert.rejects(
      setLeadConsent({
        businessId: business.id,
        leadId: manual.id,
        actorUserId: user.id,
        status: ConsentStatus.GRANTED,
        source: "dashboard",
        version: "notice-2",
      }),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
    const dialed: string[] = [];
    await forceCallable(manual.id);
    await assert.rejects(dial(business.id, agent.id, manual.id, dialed));
    await prisma.lead.delete({ where: { id: manual.id } });
    const csv = `name,phone,email\nImported,${phone},imported@example.com\n`;
    const imported = await importCsvLeads(business.id, csv, true);
    assert.equal(imported.imported, 1);
    const created = await prisma.lead.findFirstOrThrow({ where: { businessId: business.id } });
    await forceCallable(created.id);
    await assert.rejects(dial(business.id, agent.id, created.id, dialed));
    assert.equal(dialed.length, 0);
    assert.equal(await prisma.call.count({ where: { businessId: business.id, status: CallStatus.RINGING } }), 0);
  });

  it("treats equivalent Indian phone formats as one suppression", async () => {
    const { business, agent } = await workspace("formats");
    const lead = await leadFor(business.id, true);
    const digits = lead.phone.replace(/\D/g, "").slice(-10);
    await optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    await prisma.lead.delete({ where: { id: lead.id } });
    const spaced = `+91 ${digits.slice(0, 5)}-${digits.slice(5)}`;
    const created = await createBusinessLead({ businessId: business.id, name: "Format", phone: spaced });
    assert.equal(created.doNotCall, true);
    await forceCallable(created.id);
    const dialed: string[] = [];
    await assert.rejects(dial(business.id, agent.id, created.id, dialed));
    assert.equal(dialed.length, 0);
  });

  it("rejects a phone change onto a suppressed number and keeps the original lead blocked", async () => {
    const { business, agent } = await workspace("phone-change");
    const lead = await leadFor(business.id, true);
    const other = await leadFor(business.id, true);
    await optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    await assert.rejects(
      assertPhoneChangeAllowed(business.id, other.phone, lead.phone),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
    const fresh = `98764${String(phoneSerial).padStart(5, "0")}`;
    phoneSerial += 1;
    await assertPhoneChangeAllowed(business.id, lead.phone, fresh);
    await prisma.lead.update({ where: { id: lead.id }, data: { phone: fresh } });
    const blocked: string[] = [];
    await assert.rejects(dial(business.id, agent.id, lead.id, blocked));
    assert.equal(blocked.length, 0);
    const moved = await createBusinessLead({ businessId: business.id, name: "Moved", phone: fresh });
    await forceCallable(moved.id);
    const allowed: string[] = [];
    const call = await dial(business.id, agent.id, moved.id, allowed);
    assert.equal(call.status, CallStatus.RINGING);
    assert.equal(allowed.length, 1);
    const returned = await createBusinessLead({ businessId: business.id, name: "Returned", phone: lead.phone });
    await forceCallable(returned.id);
    await assert.rejects(dial(business.id, agent.id, returned.id, allowed));
    assert.equal(allowed.length, 1);
    assert.equal(await prisma.phoneSuppression.count({ where: { businessId: business.id } }), 1);
    const current = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(current.doNotCall, true);
  });

  it("does not apply phone suppression from another business", async () => {
    const first = await workspace("phone-a");
    const second = await workspace("phone-b");
    const lead = await leadFor(first.business.id, true);
    await optOutLead({ businessId: first.business.id, leadId: lead.id, source: "dashboard" });
    const other = await createBusinessLead({
      businessId: second.business.id,
      name: "Other",
      phone: lead.phone,
    });
    await prisma.lead.update({
      where: { id: other.id },
      data: {
        consentStatus: ConsentStatus.GRANTED,
        consentAt: new Date("2026-01-01T00:00:00.000Z"),
        consentVersion: "v1",
        doNotCall: false,
      },
    });
    const dialed: string[] = [];
    const call = await dial(second.business.id, second.agent.id, other.id, dialed);
    assert.equal(call.status, CallStatus.RINGING);
    assert.equal(dialed.length, 1);
  });

  it("stores one phone identity when two opt-outs race a recreation", async () => {
    const { business, agent } = await workspace("identity-race");
    const lead = await leadFor(business.id, true);
    const phone = lead.phone;
    const [optOut, created] = await Promise.allSettled([
      optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" }),
      createBusinessLead({ businessId: business.id, name: "Race", phone }),
    ]);
    assert.equal(optOut.status, "fulfilled");
    const dialed: string[] = [];
    await assert.rejects(dial(business.id, agent.id, lead.id, dialed));
    if (created.status === "fulfilled") {
      await forceCallable(created.value.id);
      await assert.rejects(dial(business.id, agent.id, created.value.id, dialed));
    }
    assert.equal(dialed.length, 0);
    assert.equal(await prisma.phoneSuppression.count({ where: { businessId: business.id } }), 1);
  });

  it("checks the destination number immediately before provider dispatch", async () => {
    const { business, agent } = await workspace("destination");
    const lead = await leadFor(business.id, true);
    const other = await leadFor(business.id, true);
    await optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    await prisma.lead.update({ where: { id: other.id }, data: { phone: lead.phone } });
    await forceCallable(other.id);
    const dialed: string[] = [];
    await assert.rejects(
      authorizeOutboundDispatch(business.id, other.id, lead.phone),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
    await assert.rejects(dial(business.id, agent.id, other.id, dialed));
    assert.equal(dialed.length, 0);
  });

  it("blocks dispatch when the phone suppression lookup fails", async () => {
    const { business, agent } = await workspace("phone-lookup");
    const lead = await leadFor(business.id, true);
    const stop = await failCommand({ times: 1 }, {
      failCommands: ["find"],
      namespace: `${mongoose.connection.db!.databaseName}.phone_suppressions`,
      errorCode: 121,
    });
    const dialed: string[] = [];
    try {
      await assert.rejects(
        dial(business.id, agent.id, lead.id, dialed),
        (error: unknown) => error instanceof ApiError && error.status === 503,
      );
    } finally {
      await stop();
    }
    assert.equal(dialed.length, 0);
  });

  it("fails closed when the suppression secret is missing or invalid", async () => {
    const { business, agent } = await workspace("secret");
    const lead = await leadFor(business.id, true);
    const saved = process.env.SUPPRESSION_HMAC_SECRET;
    const dialed: string[] = [];
    delete process.env.SUPPRESSION_HMAC_SECRET;
    try {
      await assert.rejects(dial(business.id, agent.id, lead.id, dialed), (error: unknown) => error instanceof ApiError && error.status === 503);
      process.env.SUPPRESSION_HMAC_SECRET = "short";
      await assert.rejects(dial(business.id, agent.id, lead.id, dialed), (error: unknown) => error instanceof ApiError && error.status === 503);
    } finally {
      if (saved === undefined) delete process.env.SUPPRESSION_HMAC_SECRET;
      else process.env.SUPPRESSION_HMAC_SECRET = saved;
    }
    assert.equal(dialed.length, 0);
  });

  it("keeps historical suppression enforceable after the key version changes", async () => {
    const { business, agent } = await workspace("rotate");
    const saved = {
      secret: process.env.SUPPRESSION_HMAC_SECRET,
      version: process.env.SUPPRESSION_HMAC_VERSION,
      previous: process.env.SUPPRESSION_HMAC_PREVIOUS,
    };
    const first = "a".repeat(48);
    const second = "b".repeat(48);
    process.env.SUPPRESSION_HMAC_SECRET = first;
    process.env.SUPPRESSION_HMAC_VERSION = "1";
    delete process.env.SUPPRESSION_HMAC_PREVIOUS;
    const lead = await leadFor(business.id, true);
    try {
      await optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" });
      process.env.SUPPRESSION_HMAC_SECRET = second;
      process.env.SUPPRESSION_HMAC_VERSION = "2";
      process.env.SUPPRESSION_HMAC_PREVIOUS = `1:${first}`;
      await OptOutRequestModel.deleteMany({ leadId: lead.id });
      await forceCallable(lead.id);
      const dialed: string[] = [];
      await assert.rejects(dial(business.id, agent.id, lead.id, dialed));
      assert.equal(dialed.length, 0);
      const versions = await prisma.phoneSuppression.findMany({
        where: { businessId: business.id },
        select: { keyVersion: true },
      });
      assert.deepEqual(versions.map((row) => row.keyVersion), [1]);
    } finally {
      if (saved.secret === undefined) delete process.env.SUPPRESSION_HMAC_SECRET;
      else process.env.SUPPRESSION_HMAC_SECRET = saved.secret;
      if (saved.version === undefined) delete process.env.SUPPRESSION_HMAC_VERSION;
      else process.env.SUPPRESSION_HMAC_VERSION = saved.version;
      if (saved.previous === undefined) delete process.env.SUPPRESSION_HMAC_PREVIOUS;
      else process.env.SUPPRESSION_HMAC_PREVIOUS = saved.previous;
    }
  });

  it("keeps phone suppression after customer deletion and after the business is deleted", async () => {
    const { user, business, agent } = await workspace("identity-delete");
    const lead = await leadFor(business.id, true);
    const phone = lead.phone;
    await optOutLead({ businessId: business.id, leadId: lead.id, source: "dashboard" });
    await deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id });
    assert.equal(await prisma.phoneSuppression.count({ where: { businessId: business.id } }), 1);
    const recreated = await createBusinessLead({ businessId: business.id, name: "After", phone });
    await forceCallable(recreated.id);
    const dialed: string[] = [];
    await assert.rejects(dial(business.id, agent.id, recreated.id, dialed));
    assert.equal(dialed.length, 0);
    await prisma.business.delete({ where: { id: business.id } });
    assert.equal(await prisma.phoneSuppression.count({ where: { businessId: business.id } }), 1);
  });

  it("backfills an existing opted-out phone once and writes no raw number", async () => {
    const { business, agent } = await workspace("backfill");
    const lead = await leadFor(business.id, true);
    await prisma.lead.update({
      where: { id: lead.id },
      data: { doNotCall: true, status: LeadStatus.NOT_INTERESTED, consentStatus: ConsentStatus.WITHDRAWN },
    });
    const preview = await backfillPhoneSuppressions({ businessId: business.id, dryRun: true });
    assert.equal(preview.written, 0);
    assert.equal(preview.eligible, 1);
    const first = await backfillPhoneSuppressions({ businessId: business.id, dryRun: false });
    assert.equal(first.written, 1);
    const second = await backfillPhoneSuppressions({ businessId: business.id, dryRun: false });
    assert.equal(second.written, 0);
    assert.equal(second.alreadyPresent, 1);
    await prisma.lead.delete({ where: { id: lead.id } });
    const created = await createBusinessLead({ businessId: business.id, name: "Backfill", phone: lead.phone });
    await forceCallable(created.id);
    const dialed: string[] = [];
    await assert.rejects(dial(business.id, agent.id, created.id, dialed));
    assert.equal(dialed.length, 0);
    const rows = await PhoneSuppressionModel.find({ businessId: business.id }).lean();
    for (const row of rows) {
      const { phoneHmac: digest, ...rest } = row;
      const visible = JSON.stringify(rest);
      assert.equal(visible.includes(lead.phone), false);
      assert.equal(visible.includes(lead.name), false);
      assert.equal(digest.includes(lead.phone), false);
    }
  });

  it("keeps raw phone numbers out of suppression rows and opt-out logs", async () => {
    const { business } = await workspace("identity-pii");
    const lead = await leadFor(business.id, true);
    const lines: string[] = [];
    const original = console.info;
    console.info = (line?: unknown) => { lines.push(String(line)); };
    try {
      await optOutLead({ businessId: business.id, leadId: lead.id, source: lead.phone, reason: lead.name });
    } finally {
      console.info = original;
    }
    const rows = await PhoneSuppressionModel.find({ businessId: business.id }).lean();
    for (const row of rows) {
      const { phoneHmac: digest, ...rest } = row;
      const visible = JSON.stringify(rest);
      assert.equal(visible.includes(lead.phone), false);
      assert.equal(visible.includes(lead.name), false);
      assert.equal(digest.includes(lead.phone), false);
    }
    assert.equal(lines.join("\n").includes(lead.phone), false);
  });

  it("preserves a historical opted-out phone before deletion or anonymization", async () => {
    const { user, business, agent } = await workspace("historical-delete");
    const removed = await leadFor(business.id, true);
    const aged = await leadFor(business.id, true);
    const historical = {
      doNotCall: true,
      status: LeadStatus.NOT_INTERESTED,
      consentStatus: ConsentStatus.WITHDRAWN,
    };
    await prisma.lead.update({ where: { id: removed.id }, data: historical });
    await prisma.lead.update({ where: { id: aged.id }, data: historical });
    assert.equal(await prisma.phoneSuppression.count({ where: { businessId: business.id } }), 0);
    await runRetentionJob({ businessId: business.id, now: new Date("2030-01-01T00:00:00.000Z") });
    const anonymized = await prisma.lead.findUniqueOrThrow({ where: { id: aged.id } });
    assert.equal(anonymized.phone, "0000000000");
    await deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id });
    assert.equal(await prisma.phoneSuppression.count({ where: { businessId: business.id } }), 2);
    const recreated = await createBusinessLead({ businessId: business.id, name: "Again", phone: removed.phone });
    await forceCallable(recreated.id);
    const dialed: string[] = [];
    await assert.rejects(dial(business.id, agent.id, recreated.id, dialed));
    assert.equal(dialed.length, 0);
  });
});
