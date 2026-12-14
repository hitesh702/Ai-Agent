/**
 * Concurrent lead and minute reservations against the real database.
 * Run: npx tsx --test lib/billing/capacity-race.test.ts
 */
import "dotenv/config";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { CallStatus, SubscriptionStatus } from "@prisma/client";
import { ApiError } from "../api/http";
import { prisma } from "../db";
import { startOutboundCallForBusiness } from "../calls/start-call";
import { importCsvLeads } from "../leads/csv-import-service";
import { applyProviderSnapshot } from "../telephony/sync";
import type { TelephonyProvider } from "../telephony/types";
import { activeHoldAmount, withLeadCapacity } from "./capacity";
import { getUsageForBusiness } from "./usage";

const suffix = `cap-${Date.now()}`;
const INSIDE_CALLING_HOURS = new Date("2026-12-14T04:30:00.000Z");
const businessIds: string[] = [];
const periodStart = new Date(Date.now() - 60 * 60 * 1000);
const periodEnd = new Date(Date.now() + 30 * 86_400_000);

async function paidBusiness(name: string) {
  const owner = await prisma.user.create({
    data: { name, email: `${name}-${suffix}@example.com`, passwordHash: "x" },
  });
  const business = await prisma.business.create({
    data: { ownerId: owner.id, name: `${name} ${suffix}`, timezone: "Asia/Kolkata" },
  });
  businessIds.push(business.id);
  await prisma.subscription.create({
    data: {
      businessId: business.id,
      plan: "STARTER",
      status: SubscriptionStatus.ACTIVE,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    },
  });
  return business.id;
}

async function fillLeads(businessId: string, count: number) {
  if (count < 1) return;
  await prisma.lead.createMany({
    data: Array.from({ length: count }, (_, index) => ({
      businessId,
      name: `Lead ${index}`,
      phone: `90000${String(index).padStart(5, "0")}`,
    })),
  });
}

function provider(start: () => Promise<{ providerCallId: string }>): TelephonyProvider {
  return {
    name: "fake",
    isConfigured: () => true,
    async startOutboundCall() {
      return start();
    },
    async fetchCall() {
      throw new Error("not used");
    },
  };
}

async function agentAndLead(businessId: string, phone: string) {
  const agent = await prisma.agent.create({ data: { businessId, name: "Agent", active: true } });
  const lead = await prisma.lead.create({
    data: {
      businessId,
      name: "Caller",
      phone,
      consentStatus: "GRANTED",
      consentAt: new Date("2026-01-01T00:00:00.000Z"),
      consentVersion: "v1",
    },
  });
  return { agentId: agent.id, leadId: lead.id };
}

describe("capacity reservations", () => {
  after(async () => {
    await prisma.business.deleteMany({ where: { id: { in: businessIds } } });
    await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
    await prisma.$disconnect();
  });

  it("lets only one lead through when one slot remains", async () => {
    const businessId = await paidBusiness("leads");
    await fillLeads(businessId, 99);
    const results = await Promise.allSettled([
      withLeadCapacity(businessId, 1, () => prisma.lead.create({
        data: { businessId, name: "A", phone: "9111111111" },
      })),
      withLeadCapacity(businessId, 1, () => prisma.lead.create({
        data: { businessId, name: "B", phone: "9222222222" },
      })),
    ]);
    const ok = results.filter((result) => result.status === "fulfilled");
    const denied = results.filter((result) => result.status === "rejected");
    assert.equal(ok.length, 1);
    assert.equal(denied.length, 1);
    assert.equal(((denied[0] as PromiseRejectedResult).reason as ApiError).status, 402);
    assert.equal(await prisma.lead.count({ where: { businessId } }), 100);
  });

  it("rejects a CSV batch larger than the remaining slots", async () => {
    const businessId = await paidBusiness("csv-big");
    await fillLeads(businessId, 98);
    const csv = ["name,phone,email", "One,9333333333,a@x.com", "Two,9444444444,b@x.com", "Three,9555555555,c@x.com"].join("\n");
    await assert.rejects(importCsvLeads(businessId, csv, true), /no leads left/);
    assert.equal(await prisma.lead.count({ where: { businessId } }), 98);
    assert.equal(await activeHoldAmount(businessId, "leads"), 0);
  });

  it("lets only one of two CSV imports take the last slots", async () => {
    const businessId = await paidBusiness("csv-race");
    await fillLeads(businessId, 99);
    const file = (phone: string) => `name,phone,email\nPerson,${phone},p@x.com`;
    const results = await Promise.allSettled([
      importCsvLeads(businessId, file("9666666661"), true),
      importCsvLeads(businessId, file("9666666662"), true),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.filter((result) => result.status === "rejected").length, 1);
    assert.equal(await prisma.lead.count({ where: { businessId } }), 100);
  });

  it("releases a lead reservation when the insert fails", async () => {
    const businessId = await paidBusiness("lead-fail");
    await fillLeads(businessId, 99);
    await assert.rejects(withLeadCapacity(businessId, 1, async () => {
      throw new Error("insert failed");
    }));
    assert.equal(await activeHoldAmount(businessId, "leads"), 0);
    await withLeadCapacity(businessId, 1, () => prisma.lead.create({
      data: { businessId, name: "After", phone: "9777777777" },
    }));
    assert.equal(await prisma.lead.count({ where: { businessId } }), 100);
  });

  it("does not let one business consume another business's lead slots", async () => {
    const full = await paidBusiness("full");
    const open = await paidBusiness("open");
    await fillLeads(full, 100);
    await assert.rejects(withLeadCapacity(full, 1, async () => {
      throw new Error("should not insert");
    }), (error: unknown) => error instanceof ApiError && error.status === 402);
    await withLeadCapacity(open, 1, () => prisma.lead.create({
      data: { businessId: open, name: "Other", phone: "9888888888" },
    }));
    assert.equal(await prisma.lead.count({ where: { businessId: open } }), 1);
  });

  it("lets only one call start when one minute remains", async () => {
    const businessId = await paidBusiness("minutes");
    const first = await agentAndLead(businessId, "9010101010");
    const second = await agentAndLead(businessId, "9010101011");
    await prisma.call.create({
      data: {
        businessId,
        agentId: first.agentId,
        leadId: first.leadId,
        status: CallStatus.ENDED,
        duration: 499 * 60,
        createdAt: new Date(),
      },
    });
    let started = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dial = provider(async () => {
      started += 1;
      await gate;
      return { providerCallId: `prov-${started}-${suffix}` };
    });
    const results = Promise.allSettled([
      startOutboundCallForBusiness({ businessId, ...first }, { now: INSIDE_CALLING_HOURS, provider: dial }),
      startOutboundCallForBusiness({ businessId, agentId: first.agentId, leadId: second.leadId }, { now: INSIDE_CALLING_HOURS, provider: dial }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    release();
    const settled = await results;
    assert.equal(settled.filter((result) => result.status === "fulfilled").length, 1);
    const denied = settled.find((result) => result.status === "rejected") as PromiseRejectedResult;
    assert.equal(denied.reason instanceof ApiError && denied.reason.status, 402);
    assert.equal(started, 1);
  });

  it("releases the minute when the provider refuses the call", async () => {
    const businessId = await paidBusiness("provider-fail");
    const seat = await agentAndLead(businessId, "9010101020");
    await prisma.call.create({
      data: {
        businessId,
        agentId: seat.agentId,
        leadId: seat.leadId,
        status: CallStatus.ENDED,
        duration: 499 * 60,
      },
    });
    const failing = provider(async () => {
      throw new Error("provider down");
    });
    await assert.rejects(
      startOutboundCallForBusiness({ businessId, ...seat }, { now: INSIDE_CALLING_HOURS, provider: failing }),
      /voice provider/i,
    );
    assert.equal(await activeHoldAmount(businessId, "minutes"), 0);
    const retry = await startOutboundCallForBusiness(
      { businessId, ...seat },
      { now: INSIDE_CALLING_HOURS, provider: provider(async () => ({ providerCallId: `ok-${suffix}` })) },
    );
    assert.equal(retry.status, CallStatus.RINGING);
  });

  it("settles the actual duration once when the webhook is repeated", async () => {
    const businessId = await paidBusiness("settle");
    const seat = await agentAndLead(businessId, "9010101030");
    const call = await startOutboundCallForBusiness(
      { businessId, ...seat },
      { now: INSIDE_CALLING_HOURS, provider: provider(async () => ({ providerCallId: `done-${suffix}` })) },
    );
    const snapshot = {
      providerCallId: `done-${suffix}`,
      status: "ended",
      durationSeconds: 125,
      raw: {},
    };
    await applyProviderSnapshot({ callaiCallId: call.id, snapshot });
    await applyProviderSnapshot({ callaiCallId: call.id, snapshot });
    const usage = await getUsageForBusiness(businessId);
    assert.equal(usage.minutesUsed, 3, "125 seconds rounds up to 3 minutes, once");
    assert.equal(await activeHoldAmount(businessId, "minutes"), 0);
  });

  it("drops a minute hold when no final webhook arrives", async () => {
    const businessId = await paidBusiness("expire");
    const first = await agentAndLead(businessId, "9010101040");
    const second = await agentAndLead(businessId, "9010101041");
    await prisma.call.create({
      data: {
        businessId,
        agentId: first.agentId,
        leadId: first.leadId,
        status: CallStatus.ENDED,
        duration: 499 * 60,
      },
    });
    await startOutboundCallForBusiness(
      { businessId, ...first },
      { now: INSIDE_CALLING_HOURS, provider: provider(async () => ({ providerCallId: "held" })), minuteHoldMs: 2_000 },
    );
    await assert.rejects(
      startOutboundCallForBusiness(
        { businessId, agentId: first.agentId, leadId: second.leadId },
        { now: INSIDE_CALLING_HOURS, provider: provider(async () => ({ providerCallId: "blocked" })) },
      ),
      (error: unknown) => error instanceof ApiError && error.status === 402,
    );
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    const later = await startOutboundCallForBusiness(
      { businessId, agentId: first.agentId, leadId: second.leadId },
      { now: INSIDE_CALLING_HOURS, provider: provider(async () => ({ providerCallId: "after-expiry" })) },
    );
    assert.equal(later.status, CallStatus.RINGING);
  });

  it("does not let one business consume another business's minutes", async () => {
    const full = await paidBusiness("min-full");
    const open = await paidBusiness("min-open");
    const fullSeat = await agentAndLead(full, "9010101050");
    const openSeat = await agentAndLead(open, "9010101051");
    await prisma.call.create({
      data: {
        businessId: full,
        agentId: fullSeat.agentId,
        leadId: fullSeat.leadId,
        status: CallStatus.ENDED,
        duration: 500 * 60,
      },
    });
    await assert.rejects(
      startOutboundCallForBusiness(
        { businessId: full, ...fullSeat },
        { now: INSIDE_CALLING_HOURS, provider: provider(async () => ({ providerCallId: "no" })) },
      ),
      (error: unknown) => error instanceof ApiError && error.status === 402,
    );
    const started = await startOutboundCallForBusiness(
      { businessId: open, ...openSeat },
      { now: INSIDE_CALLING_HOURS, provider: provider(async () => ({ providerCallId: "yes" })) },
    );
    assert.equal(started.businessId, open);
  });
});
