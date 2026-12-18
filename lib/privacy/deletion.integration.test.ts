import "@/lib/testing/install-node-async-local-storage";
import "@/lib/testing/require-launcher";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { createRequire } from "node:module";
import { CallStatus, SubscriptionStatus } from "@prisma/client";
import mongoose from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { hashPassword } from "@/lib/auth/password";
import { prisma } from "@/lib/db";
import { MODEL_MAP, PrivacyAuditEventModel } from "@/lib/models/mongoose";
import { deleteOwnedBusiness, deleteWorkspaceCustomerData } from "@/lib/privacy/deletion";
import { runRetentionJob } from "@/lib/privacy/retention-service";

const suffix = `privacy-${Date.now()}`;
const password = "password123";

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

function withIsolatedRequest<T>(run: () => Promise<T>): Promise<T> {
  const nodeRequire = createRequire(`${process.cwd()}/package.json`);
  const headersPath = nodeRequire.resolve("next/headers.js");
  const localRequire = createRequire(headersPath);
  const storage = localRequire("./dist/server/app-render/work-unit-async-storage.external.js")
    .workUnitAsyncStorage as { run<R>(store: unknown, fn: () => R): R };
  const pageStorage = localRequire("./dist/server/app-render/work-async-storage.external.js")
    .workAsyncStorage as { run<R>(store: unknown, fn: () => R): R };
  const { RequestCookies, ResponseCookies } = localRequire("./dist/server/web/spec-extension/cookies.js") as {
    RequestCookies: new (headers: Headers) => unknown;
    ResponseCookies: new (headers: Headers) => unknown;
  };
  const headers = new Headers();
  const responseCookies = new ResponseCookies(headers);
  const store = {
    type: "request",
    phase: "action",
    implicitTags: { headers: new WeakMap() },
    url: { pathname: "/api/privacy", search: "" },
    headers,
    cookies: new RequestCookies(headers),
    mutableCookies: responseCookies,
    userspaceMutableCookies: responseCookies,
    rootParams: {},
    resumeDataCache: null,
  };
  const page = { route: "/api/privacy", forceStatic: false, dynamicShouldError: false };
  return pageStorage.run(page, () => storage.run(store, run));
}

async function failCommand(mode: { times: number } | { skip: number }, data: Record<string, unknown>) {
  const admin = mongoose.connection.db!.admin();
  await admin.command({ configureFailPoint: "failCommand", mode, data });
  return () => admin.command({ configureFailPoint: "failCommand", mode: "off" });
}

async function owner(name: string) {
  return prisma.user.create({
    data: { name, email: `${name}-${suffix}@example.com`, passwordHash: await hashPassword(password) },
  });
}

async function workspace(userId: string, name: string) {
  return prisma.business.create({ data: { ownerId: userId, name } });
}

async function customer(businessId: string, index: number) {
  const personalName = `Customer ${suffix} ${index}`;
  const personalPhone = `9${String(800000000 + index).padStart(9, "0")}`;
  const personalEmail = `customer-${suffix}-${index}@example.com`;
  const lead = await prisma.lead.create({
    data: { businessId, name: personalName, phone: personalPhone, email: personalEmail },
  });
  return { lead, personalName, personalPhone, personalEmail };
}

async function auditRows(businessId: string) {
  return prisma.privacyAuditEvent.findMany({ where: { businessId } });
}

function named<T extends { event: string }>(rows: T[], event: string) {
  return rows.filter((row) => row.event === event);
}

after(async () => {
  await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
  await prisma.$disconnect();
});

describe("privacy deletion audits", { concurrency: 1 }, () => {
  it("commits a completion audit in the same transaction as customer data deletion", async () => {
    const user = await owner("success");
    const business = await workspace(user.id, `Success ${suffix}`);
    const spare = await workspace(user.id, `Spare ${suffix}`);
    await customer(business.id, 1);
    await customer(business.id, 2);
    const result = await deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id });
    assert.equal(result.leads, 2);
    assert.equal(await prisma.lead.count({ where: { businessId: business.id } }), 0);
    const rows = await auditRows(business.id);
    assert.equal(named(rows, "DATA_DELETION_REQUESTED").length, 1);
    assert.equal(named(rows, "DATA_DELETED").length, 1);
    assert.equal(named(rows, "DATA_DELETED")[0].resourceType, "customer_data");
    assert.equal(named(rows, "DATA_DELETED")[0].resourceId, business.id);

    const removed = await deleteOwnedBusiness({
      businessId: spare.id,
      userId: user.id,
      password,
      confirmName: spare.name,
    });
    assert.equal(removed.deletedBusiness, true);
    assert.equal(removed.accountDeleted, false);
    assert.equal(await prisma.business.count({ where: { id: spare.id } }), 0);
    assert.equal(await prisma.business.count({ where: { id: business.id } }), 1);
    const spareAudits = await auditRows(spare.id);
    assert.equal(named(spareAudits, "DATA_DELETION_REQUESTED").length, 1);
    assert.equal(named(spareAudits, "DATA_DELETED").length, 1);

    const account = await withIsolatedRequest(() => deleteOwnedBusiness({
      businessId: business.id,
      userId: user.id,
      password,
      confirmName: business.name,
    }));
    assert.equal(account.deletedBusiness, true);
    assert.equal(account.accountDeleted, true);
    assert.equal(await prisma.user.count({ where: { id: user.id } }), 0);
    assert.equal(await prisma.business.count({ where: { ownerId: user.id } }), 0);
    const closed = await auditRows(business.id);
    assert.equal(named(closed, "DATA_DELETED").filter((row) => row.resourceType === "business").length, 1);
    assert.equal(named(closed, "DATA_DELETED").filter((row) => row.resourceType === "customer_data").length, 1);
  });

  it("does not write a completion audit when deletion fails", async () => {
    const user = await owner("fail");
    const business = await workspace(user.id, `Fail ${suffix}`);
    await customer(business.id, 3);
    const stop = await failCommand({ times: 1 }, {
      failCommands: ["delete"],
      namespace: `${mongoose.connection.db!.databaseName}.leads`,
      errorCode: 121,
    });
    try {
      await assert.rejects(
        deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id }),
        (error: unknown) => !(error instanceof ApiError && error.status < 500),
      );
    } finally {
      await stop();
    }
    assert.equal(await prisma.lead.count({ where: { businessId: business.id } }), 1);
    const rows = await auditRows(business.id);
    assert.equal(named(rows, "DATA_DELETED").length, 0);
  });

  it("rolls back the deletion when the completion audit insert fails", async () => {
    const user = await owner("audit-fail");
    const business = await workspace(user.id, `Audit fail ${suffix}`);
    await customer(business.id, 4);
    const stop = await failCommand({ skip: 1 }, {
      failCommands: ["insert"],
      namespace: `${mongoose.connection.db!.databaseName}.privacy_audit_events`,
      errorCode: 121,
    });
    try {
      await assert.rejects(deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id }));
    } finally {
      await stop();
    }
    assert.equal(await prisma.lead.count({ where: { businessId: business.id } }), 1);
    const rows = await auditRows(business.id);
    assert.equal(named(rows, "DATA_DELETION_REQUESTED").length, 1);
    assert.equal(named(rows, "DATA_DELETED").length, 0);
  });

  it("retries a transient transaction without a duplicate completion audit", async () => {
    const user = await owner("retry");
    const business = await workspace(user.id, `Retry ${suffix}`);
    await customer(business.id, 5);
    const stop = await failCommand({ times: 1 }, {
      failCommands: ["delete"],
      namespace: `${mongoose.connection.db!.databaseName}.leads`,
      errorCode: 251,
      errorLabels: ["TransientTransactionError"],
    });
    try {
      const result = await deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id });
      assert.equal(result.leads, 1);
    } finally {
      await stop();
    }
    assert.equal(await prisma.lead.count({ where: { businessId: business.id } }), 0);
    const rows = await auditRows(business.id);
    assert.equal(named(rows, "DATA_DELETION_REQUESTED").length, 1);
    assert.equal(named(rows, "DATA_DELETED").length, 1);
  });

  it("returns a consistent outcome when deletion is repeated", async () => {
    const user = await owner("repeat");
    const business = await workspace(user.id, `Repeat ${suffix}`);
    await customer(business.id, 6);
    const first = await deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id });
    const second = await deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id });
    assert.equal(first.leads, 1);
    assert.equal(second.leads, 0);
    assert.equal(await prisma.lead.count({ where: { businessId: business.id } }), 0);
    const rows = await auditRows(business.id);
    assert.equal(named(rows, "DATA_DELETION_REQUESTED").length, 2);
    assert.equal(named(rows, "DATA_DELETED").length, 2);
    const removed = await withIsolatedRequest(() => deleteOwnedBusiness({
      businessId: business.id,
      userId: user.id,
      password,
      confirmName: business.name,
    }));
    assert.equal(removed.deletedBusiness, true);
    assert.equal(removed.accountDeleted, true);
    await assert.rejects(deleteOwnedBusiness({
      businessId: business.id,
      userId: user.id,
      password,
      confirmName: business.name,
    }), (error: unknown) => error instanceof ApiError && error.status === 404);
    const businessAudits = await auditRows(business.id);
    assert.equal(named(businessAudits, "DATA_DELETED").filter((row) => row.resourceType === "business").length, 1);
    assert.equal(await prisma.business.count({ where: { id: business.id } }), 0);
    assert.equal(await prisma.user.count({ where: { id: user.id } }), 0);
  });

  it("keeps concurrent deletions consistent", async () => {
    const user = await owner("concurrent");
    const business = await workspace(user.id, `Concurrent ${suffix}`);
    const spare = await workspace(user.id, `Concurrent spare ${suffix}`);
    await customer(business.id, 7);
    await customer(business.id, 8);
    const leadResults = await Promise.allSettled([
      deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id }),
      deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id }),
    ]);
    assert.equal(leadResults.filter((result) => result.status === "fulfilled").length, 2);
    assert.equal(await prisma.lead.count({ where: { businessId: business.id } }), 0);
    const leadAudits = await auditRows(business.id);
    assert.equal(named(leadAudits, "DATA_DELETION_REQUESTED").length, 2);
    assert.equal(named(leadAudits, "DATA_DELETED").length, 2);

    const businessResults = await Promise.allSettled([
      deleteOwnedBusiness({ businessId: spare.id, userId: user.id, password, confirmName: spare.name }),
      deleteOwnedBusiness({ businessId: spare.id, userId: user.id, password, confirmName: spare.name }),
    ]);
    assert.equal(businessResults.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(businessResults.filter((result) => result.status === "rejected").length, 1);
    const rejected = businessResults.find((result) => result.status === "rejected");
    assert.ok(rejected?.status === "rejected" && rejected.reason instanceof ApiError && rejected.reason.status === 404);
    assert.equal(await prisma.business.count({ where: { id: spare.id } }), 0);
    assert.equal(await prisma.business.count({ where: { id: business.id } }), 1);
    const spareAudits = await auditRows(spare.id);
    assert.equal(named(spareAudits, "DATA_DELETED").length, 1);
    assert.ok(named(spareAudits, "DATA_DELETION_REQUESTED").length >= 1);
    assert.equal(await prisma.user.count({ where: { id: user.id } }), 1);
  });

  it("rejects a deletion for a business the user does not own", async () => {
    const ownerA = await owner("tenant-a");
    const ownerB = await owner("tenant-b");
    const businessA = await workspace(ownerA.id, `Owned A ${suffix}`);
    const businessB = await workspace(ownerB.id, `Owned B ${suffix}`);
    const kept = await customer(businessB.id, 9);
    await assert.rejects(deleteOwnedBusiness({
      businessId: businessB.id,
      userId: ownerA.id,
      password,
      confirmName: businessB.name,
    }), (error: unknown) => error instanceof ApiError && error.status === 404);
    assert.equal(await prisma.business.count({ where: { id: businessB.id } }), 1);
    assert.equal(await prisma.lead.count({ where: { id: kept.lead.id } }), 1);
    assert.equal((await auditRows(businessB.id)).length, 0);
    assert.equal(await prisma.business.count({ where: { id: businessA.id } }), 1);
  });

  it("leaves the other tenant unchanged when a deletion rolls back or retries", async () => {
    const userA = await owner("isolate-a");
    const userB = await owner("isolate-b");
    const businessA = await workspace(userA.id, `Isolate A ${suffix}`);
    const businessB = await workspace(userB.id, `Isolate B ${suffix}`);
    await customer(businessA.id, 10);
    const stable = await customer(businessB.id, 11);
    const before = await auditRows(businessB.id);

    const stopRollback = await failCommand({ times: 1 }, {
      failCommands: ["delete"],
      namespace: `${mongoose.connection.db!.databaseName}.leads`,
      errorCode: 121,
    });
    try {
      await assert.rejects(deleteWorkspaceCustomerData({ businessId: businessA.id, actorUserId: userA.id }));
    } finally {
      await stopRollback();
    }

    const stopRetry = await failCommand({ times: 1 }, {
      failCommands: ["delete"],
      namespace: `${mongoose.connection.db!.databaseName}.leads`,
      errorCode: 251,
      errorLabels: ["TransientTransactionError"],
    });
    try {
      await deleteWorkspaceCustomerData({ businessId: businessA.id, actorUserId: userA.id });
    } finally {
      await stopRetry();
    }

    const leadB = await prisma.lead.findUniqueOrThrow({ where: { id: stable.lead.id } });
    assert.equal(leadB.name, stable.personalName);
    assert.equal(leadB.phone, stable.personalPhone);
    assert.equal(leadB.email, stable.personalEmail);
    assert.equal(await prisma.lead.count({ where: { businessId: businessB.id } }), 1);
    assert.deepEqual(await auditRows(businessB.id), before);
    assert.equal(await prisma.lead.count({ where: { businessId: businessA.id } }), 0);
    const rowsA = await auditRows(businessA.id);
    assert.equal(named(rowsA, "DATA_DELETED").length, 1);
  });

  it("uses one transaction session for the deletion and the completion audit", async () => {
    const user = await owner("session");
    const business = await workspace(user.id, `Session ${suffix}`);
    await customer(business.id, 12);
    const tracker = trackCommands();
    try {
      await deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id });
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
      commands.some((command) => command.name === "delete") && commands.some((command) => command.name === "insert"));
    assert.ok(paired.length >= 1);
    assert.equal(new Set(transactional.map((command) => command.lsid)).size, 1);
    assert.equal(tracker.overlap, 0);
    assert.equal(named(await auditRows(business.id), "DATA_DELETED").length, 1);
  });

  it("keeps the deletion-requested record when deletion fails", async () => {
    const user = await owner("intent");
    const business = await workspace(user.id, `Intent ${suffix}`);
    await customer(business.id, 13);
    const stop = await failCommand({ times: 1 }, {
      failCommands: ["delete"],
      namespace: `${mongoose.connection.db!.databaseName}.leads`,
      errorCode: 121,
    });
    try {
      await assert.rejects(deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id }));
    } finally {
      await stop();
    }
    const rows = await auditRows(business.id);
    assert.equal(named(rows, "DATA_DELETION_REQUESTED").length, 1);
    assert.equal(named(rows, "DATA_DELETION_REQUESTED")[0].resourceType, "customer_data");
    assert.equal(named(rows, "DATA_DELETED").length, 0);
    assert.equal(await prisma.lead.count({ where: { businessId: business.id } }), 1);
  });

  it("does not store customer personal information in privacy audit records", async () => {
    const user = await owner("redacted");
    const business = await workspace(user.id, `Redacted ${suffix}`);
    const personal = await customer(business.id, 14);
    await deleteWorkspaceCustomerData({ businessId: business.id, actorUserId: user.id });
    const stored = await PrivacyAuditEventModel.find({ businessId: business.id }).lean();
    assert.ok(stored.length >= 2);
    const forbidden = [personal.personalName, personal.personalPhone, personal.personalEmail, password];
    for (const row of stored) {
      const serialized = JSON.stringify(row);
      for (const secret of forbidden) assert.equal(serialized.includes(secret), false);
      assert.equal("name" in row, false);
      assert.equal("phone" in row, false);
      assert.equal("email" in row, false);
      assert.equal("transcript" in row, false);
      assert.equal("recordingUrl" in row, false);
    }
  });

  it("rolls back call and result redaction when the retention write fails", async () => {
    const user = await owner("retention");
    const business = await workspace(user.id, `Retention ${suffix}`);
    const agent = await prisma.agent.create({ data: { businessId: business.id, name: "retention agent" } });
    const personal = await customer(business.id, 15);
    const call = await prisma.call.create({
      data: {
        businessId: business.id,
        leadId: personal.lead.id,
        agentId: agent.id,
        status: CallStatus.ENDED,
        summary: "keep-summary",
        createdAt: new Date("2020-01-01"),
      },
    });
    await prisma.callResult.create({ data: { callId: call.id, summary: "keep-result" } });
    const model = MODEL_MAP.callResult as unknown as { updateMany: (...args: unknown[]) => unknown };
    const original = model.updateMany;
    model.updateMany = () => { throw new Error("second redaction failed"); };
    const previous = process.env.DATA_RETENTION_DAYS;
    process.env.DATA_RETENTION_DAYS = "1";
    try {
      await assert.rejects(
        runRetentionJob({ businessId: business.id, now: new Date("2026-01-01") }),
        /second redaction failed/,
      );
    } finally {
      model.updateMany = original;
      if (previous === undefined) delete process.env.DATA_RETENTION_DAYS;
      else process.env.DATA_RETENTION_DAYS = previous;
    }
    assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: call.id } })).summary, "keep-summary");
    assert.equal((await prisma.callResult.findFirstOrThrow({ where: { callId: call.id } })).summary, "keep-result");
  });

  it("stops provider billing before deletion and keeps suppression, refunds, and other tenants", async () => {
    const user = await owner("delete-safe");
    const business = await workspace(user.id, `Delete ${suffix}`);
    const other = await workspace(user.id, `Other ${suffix}`);
    const agent = await prisma.agent.create({ data: { businessId: business.id, name: "agent" } });
    const otherAgent = await prisma.agent.create({ data: { businessId: other.id, name: "other agent" } });
    const personal = await customer(business.id, 21);
    await prisma.lead.update({ where: { id: personal.lead.id }, data: { doNotCall: true } });
    const otherLead = await customer(other.id, 22);
    const campaign = await prisma.campaign.create({
      data: { businessId: business.id, agentId: agent.id, name: "running", leads: { create: [{ leadId: personal.lead.id }] } },
    });
    const followUp = await prisma.followUp.create({
      data: { businessId: business.id, leadId: personal.lead.id, scheduledAt: new Date() },
    });
    const otherCampaign = await prisma.campaign.create({
      data: { businessId: other.id, agentId: otherAgent.id, name: "other" },
    });
    const subscription = await prisma.subscription.create({
      data: {
        businessId: business.id,
        plan: "STARTER",
        status: SubscriptionStatus.ACTIVE,
        providerSubscriptionId: `sub_del_${suffix}`,
        paymentEnvironment: "test",
        currentPeriodEnd: new Date("2027-02-01T00:00:00.000Z"),
      },
    });
    const call = await prisma.call.create({
      data: {
        businessId: business.id,
        leadId: personal.lead.id,
        agentId: agent.id,
        providerCallId: `vapi-del-${suffix}`,
        status: CallStatus.ENDED,
      },
    });
    await prisma.recordingDeletion.create({
      data: {
        businessId: business.id,
        callId: call.id,
        providerCallId: `vapi-del-${suffix}`,
        status: "UNCERTAIN",
        attempts: 1,
        nextAttemptAt: new Date(),
        requestedAt: new Date(),
      },
    });
    const { RefundRequestModel } = await import("@/lib/models/mongoose");
    const refund = await RefundRequestModel.create({
      _id: `refund-del-${suffix}`,
      businessId: business.id,
      actorUserId: user.id,
      providerPaymentId: `pay_del_${suffix}`,
      providerSubscriptionId: `sub_del_${suffix}`,
      reason: "duplicate",
      status: "PROCESSING",
      amountPaise: 1000,
      currency: "INR",
      providerRefundId: null,
      updatedAt: new Date(),
    });
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    await assert.rejects(
      () => deleteOwnedBusiness({
        businessId: business.id,
        userId: user.id,
        password,
        confirmName: business.name,
        stopCharging: async () => {
          throw timeout;
        },
      }),
      (error: unknown) => error instanceof ApiError && error.status === 503,
    );
    assert.equal(await prisma.business.count({ where: { id: business.id } }), 1);
    assert.equal(await prisma.campaign.count({ where: { id: campaign.id } }), 1);

    let stops = 0;
    const removed = await deleteOwnedBusiness({
      businessId: business.id,
      userId: user.id,
      password,
      confirmName: business.name,
      stopCharging: async (subscriptionId) => {
        stops += 1;
        assert.equal(subscriptionId, `sub_del_${suffix}`);
      },
    });
    assert.equal(removed.deletedBusiness, true);
    assert.equal(removed.accountDeleted, false);
    assert.equal(stops, 1);
    assert.equal(await prisma.business.count({ where: { id: business.id } }), 0);
    assert.equal(await prisma.business.count({ where: { id: other.id } }), 1);
    assert.equal(await prisma.lead.count({ where: { id: otherLead.lead.id } }), 1);
    assert.equal(await prisma.campaign.count({ where: { id: campaign.id } }), 0);
    assert.equal(await prisma.followUp.count({ where: { id: followUp.id } }), 0);
    assert.equal(await prisma.campaign.count({ where: { id: otherCampaign.id } }), 1);
    assert.equal(
      (await prisma.subscription.findUnique({ where: { id: subscription.id } }))?.status,
      SubscriptionStatus.CANCELLED,
    );
    assert.ok(await prisma.phoneSuppression.count({ where: { businessId: business.id } }) >= 1);
    assert.ok(await prisma.recordingDeletion.count({ where: { callId: call.id } }) >= 1);
    assert.equal((await RefundRequestModel.findById(refund._id).lean())?.status, "PROCESSING");
    assert.ok(named(await auditRows(business.id), "DATA_DELETED").length >= 1);
  });
});
