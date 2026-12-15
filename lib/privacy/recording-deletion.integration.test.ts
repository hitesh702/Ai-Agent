import "@/lib/testing/require-launcher";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { CallStatus } from "@prisma/client";
import mongoose from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { presentCalls } from "@/lib/calls/recording";
import { prisma } from "@/lib/db";
import { clearCallRecording } from "@/lib/privacy/deletion";
import { reconcileRecordingDeletions, requeueExhaustedRecordingDeletions } from "@/lib/privacy/recording-deletion";
import { POST as reconcileRoute } from "@/app/api/privacy/recording-deletions/reconcile/route";
import { runRetentionJob } from "@/lib/privacy/retention-service";
import { applyProviderSnapshot } from "@/lib/telephony/sync";

const suffix = `recdel-${Date.now()}`;
let serial = 0;

function mockFetch(status: number, fail?: Error, delayMs = 0, recordingStatus = 404) {
  const deletes: string[] = [];
  const lookups: string[] = [];
  const openTransactions = new Set<number>();
  const client = mongoose.connection.getClient();
  const started = (event: { requestId: number; commandName: string; command: { txnNumber?: unknown } }) => {
    if (event.command.txnNumber != null && event.commandName !== "abortTransaction" && event.commandName !== "commitTransaction") {
      openTransactions.add(event.requestId);
    }
  };
  const finished = (event: { requestId: number }) => {
    openTransactions.delete(event.requestId);
  };
  client.on("commandStarted", started as never);
  client.on("commandSucceeded", finished as never);
  client.on("commandFailed", finished as never);
  const original = globalThis.fetch;
  process.env.VAPI_API_KEY = "test-key";
  process.env.VAPI_PHONE_NUMBER_ID = "test-phone";
  let providerSawTransaction = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (openTransactions.size > 0) providerSawTransaction = true;
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const url = String(input);
    if (init?.method === "DELETE") {
      deletes.push(url);
      if (fail) throw fail;
      const body = status === 202 ? JSON.stringify({ ids: ["bulk-job"] }) : "null";
      return new Response(body, { status, headers: { "content-type": "application/json" } });
    }
    lookups.push(url);
    if (recordingStatus === 302) {
      return new Response(null, { status: 302, headers: { location: "https://storage.example/still.wav" } });
    }
    return new Response(null, { status: recordingStatus });
  }) as typeof fetch;
  return {
    deletes,
    lookups,
    sawTransaction: () => providerSawTransaction,
    restore() {
      globalThis.fetch = original;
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

async function recordedCall(label: string) {
  serial += 1;
  const user = await prisma.user.create({
    data: { name: label, email: `${label}-${suffix}@example.com`, passwordHash: "hash" },
  });
  const business = await prisma.business.create({ data: { ownerId: user.id, name: `${label} ${suffix}` } });
  const other = await prisma.business.create({ data: { ownerId: user.id, name: `${label} other ${suffix}` } });
  const agent = await prisma.agent.create({ data: { businessId: business.id, name: label } });
  const lead = await prisma.lead.create({
    data: { businessId: business.id, name: `Lead ${label}`, phone: `98${String(10000000 + serial).padStart(8, "0")}` },
  });
  const call = await prisma.call.create({
    data: {
      businessId: business.id,
      leadId: lead.id,
      agentId: agent.id,
      status: CallStatus.ENDED,
      provider: "vapi",
      providerCallId: `prov-${label}-${suffix}`,
      recordingUrl: `https://storage.example/${label}.wav`,
    },
  });
  return { user, business, other, call };
}

async function deletionRow(callId: string) {
  return prisma.recordingDeletion.findFirst({ where: { callId } });
}

async function deletedAudits(businessId: string) {
  const rows = await prisma.privacyAuditEvent.findMany({ where: { businessId, resourceType: "recording" } });
  return rows.filter((row) => row.event === "DATA_DELETED");
}

after(async () => {
  delete process.env.VAPI_API_KEY;
  delete process.env.VAPI_PHONE_NUMBER_ID;
  await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
  await prisma.$disconnect();
});

describe("recording deletion consistency", { concurrency: 1 }, () => {
  it("confirms deletion only after an accepted delete and a recording lookup that finds nothing", async () => {
    const provider = mockFetch(200);
    try {
      const { user, business, call } = await recordedCall("ok");
      const result = await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      assert.equal(result.providerDeletionConfirmed, true);
      assert.equal(provider.deletes.length, 1);
      assert.equal(provider.sawTransaction(), false);
      assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: call.id } })).recordingUrl, null);
      assert.equal((await deletionRow(call.id))?.status, "COMPLETED");
      assert.equal((await deletedAudits(business.id)).length, 1);
      const visible = await presentCalls(business.id, [await prisma.call.findUniqueOrThrow({ where: { id: call.id } })]);
      assert.equal(visible[0].recordingUrl, null);
    } finally {
      provider.restore();
    }
  });

  it("keeps access blocked and withholds the completion audit when the provider rejects the delete", async () => {
    const provider = mockFetch(500);
    try {
      const { user, business, call } = await recordedCall("reject");
      const result = await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      assert.equal(result.providerDeletionConfirmed, false);
      assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: call.id } })).recordingUrl, null);
      assert.equal((await presentCalls(business.id, [{ id: call.id, recordingUrl: "https://storage.example/reject.wav" }]))[0].recordingUrl, null);
      const row = await deletionRow(call.id);
      assert.equal(row?.status, "UNCERTAIN");
      assert.equal(row?.lastError, "provider_unconfirmed");
      assert.equal((await deletedAudits(business.id)).length, 0);
      assert.equal(JSON.stringify(row).includes(".wav"), false);
    } finally {
      provider.restore();
    }
  });

  it("records an uncertain outcome when the provider times out", async () => {
    const provider = mockFetch(200, new Error("The operation was aborted due to timeout"));
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (line?: unknown) => warnings.push(String(line));
    try {
      const { user, business, call } = await recordedCall("timeout");
      const result = await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      assert.equal(result.providerDeletionConfirmed, false);
      assert.equal((await deletionRow(call.id))?.lastError, "provider_uncertain");
      assert.equal((await deletedAudits(business.id)).length, 0);
      assert.equal(warnings.some((line) => line.includes(".wav")), false);
    } finally {
      console.warn = original;
      provider.restore();
    }
  });

  it("does not treat provider 404 as a confirmed deletion", async () => {
    const provider = mockFetch(404);
    try {
      const { user, business, call } = await recordedCall("missing");
      const result = await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      assert.equal(result.providerDeletionConfirmed, false);
      assert.notEqual((await deletionRow(call.id))?.status, "COMPLETED");
      assert.equal((await deletedAudits(business.id)).length, 0);
    } finally {
      provider.restore();
    }
  });

  it("keeps the deletion recoverable when the completion audit insert fails", async () => {
    const provider = mockFetch(200);
    const { user, business, call } = await recordedCall("audit");
    const stop = await failCommand({ skip: 1 }, {
      failCommands: ["insert"],
      namespace: `${mongoose.connection.db!.databaseName}.privacy_audit_events`,
      errorCode: 121,
    });
    try {
      await assert.rejects(clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id }));
      assert.equal(provider.deletes.length, 1);
      assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: call.id } })).recordingUrl, null);
      assert.notEqual((await deletionRow(call.id))?.status, "COMPLETED");
      assert.equal((await deletedAudits(business.id)).length, 0);
      await stop();
      provider.restore();
      const retry = mockFetch(200);
      try {
        const summary = await reconcileRecordingDeletions({
          businessId: business.id,
          now: new Date(Date.now() + 60_000),
        });
        assert.equal(summary.confirmed, 1);
        assert.equal((await deletionRow(call.id))?.status, "COMPLETED");
        assert.equal((await deletedAudits(business.id)).length, 1);
      } finally {
        retry.restore();
      }
    } finally {
      await stop();
      provider.restore();
    }
  });

  it("retries a transient completion transaction without a second audit", async () => {
    const provider = mockFetch(200);
    const { user, business, call } = await recordedCall("retry");
    const stop = await failCommand({ times: 1 }, {
      failCommands: ["update"],
      namespace: `${mongoose.connection.db!.databaseName}.recording_deletions`,
      errorCode: 251,
      errorLabels: ["TransientTransactionError"],
    });
    try {
      const result = await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      assert.equal(result.providerDeletionConfirmed, true);
      assert.equal(provider.deletes.length, 1);
      assert.equal((await deletedAudits(business.id)).length, 1);
    } finally {
      await stop();
      provider.restore();
    }
  });

  it("does not call the provider again after the deletion is complete", async () => {
    const provider = mockFetch(200);
    try {
      const { user, business, call } = await recordedCall("repeat");
      await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      const second = await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      assert.equal(second.providerDeletionConfirmed, true);
      assert.equal(provider.deletes.length, 1);
      assert.equal((await deletedAudits(business.id)).length, 1);
    } finally {
      provider.restore();
    }
  });

  it("lets only one of two overlapping deletions call the provider", async () => {
    const provider = mockFetch(200, undefined, 50);
    try {
      const { user, business, call } = await recordedCall("race");
      const results = await Promise.all([
        clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id }),
        clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id }),
      ]);
      assert.equal(provider.deletes.length, 1);
      assert.equal(results.filter((result) => result.providerDeletionConfirmed).length, 1);
      assert.equal((await deletedAudits(business.id)).length, 1);
      assert.equal((await deletionRow(call.id))?.status, "COMPLETED");
    } finally {
      provider.restore();
    }
  });

  it("does not let a later webhook restore the recording URL", async () => {
    const provider = mockFetch(500);
    try {
      const { user, business, call } = await recordedCall("webhook");
      await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      await applyProviderSnapshot({
        callaiCallId: call.id,
        providerName: "vapi",
        snapshot: {
          providerCallId: call.providerCallId!,
          status: "ended",
          recordingUrl: "https://storage.example/restored.wav",
          raw: {},
        },
      });
      assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: call.id } })).recordingUrl, null);
    } finally {
      provider.restore();
    }
  });

  it("rejects a recording deletion for another business", async () => {
    const provider = mockFetch(200);
    try {
      const { user, other, call } = await recordedCall("tenant");
      await assert.rejects(
        clearCallRecording({ businessId: other.id, callId: call.id, actorUserId: user.id }),
        (error: unknown) => error instanceof ApiError && error.status === 404,
      );
      assert.equal(provider.deletes.length, 0);
      assert.equal(await deletionRow(call.id), null);
    } finally {
      provider.restore();
    }
  });

  it("keeps an unresolved deletion row when retention clears an old recording URL", async () => {
    const provider = mockFetch(500);
    try {
      const { user, business, call } = await recordedCall("retain");
      await prisma.call.update({ where: { id: call.id }, data: { createdAt: new Date("2020-01-01") } });
      await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      await prisma.call.update({
        where: { id: call.id },
        data: { recordingUrl: "https://storage.example/retain.wav" },
      });
      const previous = process.env.DATA_RETENTION_DAYS;
      process.env.DATA_RETENTION_DAYS = "1";
      try {
        await runRetentionJob({ businessId: business.id, now: new Date("2026-01-01") });
      } finally {
        if (previous === undefined) delete process.env.DATA_RETENTION_DAYS;
        else process.env.DATA_RETENTION_DAYS = previous;
      }
      assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: call.id } })).recordingUrl, null);
      assert.equal((await deletionRow(call.id))?.status, "UNCERTAIN");
    } finally {
      provider.restore();
    }
  });

  it("does not complete when HTTP 2xx leaves the recording available", async () => {
    const provider = mockFetch(200, undefined, 0, 302);
    try {
      const { user, business, call } = await recordedCall("accepted");
      const outcome = await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      assert.equal(outcome.providerDeletionConfirmed, false);
      assert.equal(provider.deletes.length, 1);
      assert.equal(provider.lookups.length, 1);
      const row = await deletionRow(call.id);
      assert.equal(row?.status, "ACCEPTED");
      assert.equal(row?.lastError, "recording_still_present");
      const audits = await prisma.privacyAuditEvent.findMany({
        where: { businessId: business.id, event: "DATA_DELETED", resourceId: call.id },
      });
      assert.equal(audits.length, 0);
      const presented = await presentCalls(business.id, [{ ...call, recordingUrl: "https://storage.example/late.wav" }]);
      assert.equal(presented[0]?.recordingUrl, null);
    } finally {
      provider.restore();
    }
  });

  it("confirms only after a later lookup shows the recording is gone, without another delete", async () => {
    const accepted = mockFetch(200, undefined, 0, 302);
    const { user, business, call } = await recordedCall("verify");
    try {
      await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
    } finally {
      accepted.restore();
    }
    const verified = mockFetch(404);
    try {
      const outcome = await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      assert.equal(outcome.providerDeletionConfirmed, true);
      assert.equal(verified.deletes.length, 0);
      assert.equal(verified.lookups.length, 1);
      assert.equal((await deletionRow(call.id))?.status, "COMPLETED");
      const audits = await prisma.privacyAuditEvent.findMany({
        where: { businessId: business.id, event: "DATA_DELETED", resourceId: call.id },
      });
      assert.equal(audits.length, 1);
    } finally {
      verified.restore();
    }
  });

  it("does not treat a recording lookup 401 as deletion and lets an operator resume an exhausted row", async () => {
    const provider = mockFetch(200, undefined, 0, 401);
    const previousCron = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "test-cron-secret-16";
    let businessId = "";
    let callId = "";
    try {
      const { user, business, call } = await recordedCall("resume");
      businessId = business.id;
      callId = call.id;
      const outcome = await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      assert.equal(outcome.providerDeletionConfirmed, false);
      const accepted = await deletionRow(call.id);
      assert.equal(accepted?.status, "ACCEPTED");
      assert.ok(accepted?.acceptedAt);
      assert.equal((await deletedAudits(business.id)).length, 0);
      await prisma.recordingDeletion.updateMany({
        where: { id: accepted!.id },
        data: { status: "FAILED", attempts: 8, lockedUntil: null },
      });
      const stalled = await reconcileRecordingDeletions({ businessId: business.id, now: new Date(Date.now() + 60_000) });
      assert.equal(stalled.scanned, 0);
      const denied = await reconcileRoute(
        new Request("http://127.0.0.1/api/privacy/recording-deletions/reconcile?requeue=exhausted", { method: "POST" }),
      );
      assert.notEqual(denied.status, 200);
      assert.equal((await deletionRow(call.id))?.status, "FAILED");
      const revived = await requeueExhaustedRecordingDeletions({ businessId: business.id });
      assert.equal(revived.requeued, 1);
      assert.equal((await deletionRow(call.id))?.status, "ACCEPTED");
      assert.equal((await deletionRow(call.id))?.attempts, 0);
    } finally {
      if (previousCron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = previousCron;
      provider.restore();
    }
    const verified = mockFetch(404);
    try {
      const summary = await reconcileRecordingDeletions({ businessId });
      assert.equal(summary.confirmed, 1);
      assert.equal(verified.deletes.length, 0);
      assert.equal(verified.lookups.length, 1);
      assert.equal((await deletionRow(callId))?.status, "COMPLETED");
    } finally {
      verified.restore();
    }
  });

  it("treats a bulk-delete acknowledgement as unfinished", async () => {
    const provider = mockFetch(202);
    try {
      const { user, business, call } = await recordedCall("bulk");
      const outcome = await clearCallRecording({ businessId: business.id, callId: call.id, actorUserId: user.id });
      assert.equal(outcome.providerDeletionConfirmed, false);
      assert.equal(provider.lookups.length, 0);
      const row = await deletionRow(call.id);
      assert.equal(row?.status, "UNCERTAIN");
      assert.equal(row?.lastError, "provider_asynchronous");
    } finally {
      provider.restore();
    }
  });
});
