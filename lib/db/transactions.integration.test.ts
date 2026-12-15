import "@/lib/testing/install-node-async-local-storage";
import "@/lib/testing/require-launcher";
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { prisma } from "@/lib/db";
import { MongoPrisma, TransactionUnavailableError } from "@/lib/mongo-prisma";
import mongoose from "mongoose";
import { MODEL_MAP } from "@/lib/models/mongoose";
import { runRetentionJob } from "@/lib/privacy/retention-service";
import { registerAccount } from "@/lib/auth/service";
import { CallStatus } from "@prisma/client";
import { createRequire } from "node:module";

const TRANSACTION_COMMANDS = new Set([
  "find",
  "insert",
  "update",
  "delete",
  "aggregate",
  "count",
  "findAndModify",
  "commitTransaction",
  "abortTransaction",
]);

type StartedCommand = {
  requestId: number;
  commandName: string;
  command: {
    lsid?: { id?: { toString(encoding: string): string } };
    txnNumber?: unknown;
  };
};

type FinishedCommand = { requestId: number };

function sessionHex(session: { id?: { id?: unknown } } | null) {
  const id = session?.id?.id as { toString?(encoding: "hex"): string } | undefined;
  const hex = id?.toString?.("hex");
  return typeof hex === "string" ? hex : "";
}

function commandHex(event: StartedCommand) {
  return event.command.lsid?.id?.toString("hex") ?? "";
}

/** Records real driver commands, including whether one session has overlapping operations. */
function trackCommands() {
  const client = mongoose.connection.getClient();
  if (!client) throw new Error("Missing MongoDB client");
  const commands: { name: string; lsid: string; txn: string }[] = [];
  const open = new Map<number, string>();
  const active = new Map<string, number>();
  let overlap = 0;
  const started = (event: StartedCommand) => {
    const lsid = commandHex(event);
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
    get overlap() {
      return overlap;
    },
    stop() {
      client.off("commandStarted", started as never);
      client.off("commandSucceeded", finished as never);
      client.off("commandFailed", finished as never);
    },
  };
}

/**
 * Gives registerAccount the same mutable cookie scope a Server Action would have.
 * The storage object has to be the CommonJS instance Next's `cookies()` closes over.
 */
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
    url: { pathname: "/api/auth/register", search: "" },
    headers,
    cookies: new RequestCookies(headers),
    mutableCookies: responseCookies,
    userspaceMutableCookies: responseCookies,
    rootParams: {},
    resumeDataCache: null,
  };
  const page = { route: "/api/auth/register", forceStatic: false, dynamicShouldError: false };
  // cookies() ignores a work-unit store unless a page store is active too.
  return pageStorage.run(page, () => storage.run(store, run));
}

const suffix = `tx-${Date.now()}`;
const created: string[] = [];

after(async () => {
  await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
  await prisma.$disconnect();
});

it("rolls back all session-bound writes when a transaction callback fails", async () => {
  await assert.rejects(prisma.$transaction(async tx => {
    const user = await tx.user.create({ data: { name: "rollback", email: `rollback-${suffix}@example.com`, passwordHash: "x" } });
    created.push(user.id);
    await tx.business.create({ data: { ownerId: user.id, name: "must rollback" } });
    throw new Error("inject second write failure");
  }), /inject second write failure/);
  assert.equal(await prisma.user.count({ where: { email: `rollback-${suffix}@example.com` } }), 0);
});

it("uses one transaction session and never reruns a callback without it", async () => {
  const sessions = new Set<unknown>();
  let calls = 0;
  await prisma.$transaction(async tx => {
    calls++;
    assert.ok(tx.dbSession, "transaction delegate has a MongoDB session");
    sessions.add(tx.dbSession);
    const user = await tx.user.create({ data: { name: "session", email: `session-${suffix}@example.com`, passwordHash: "x" } });
    created.push(user.id);
  });
  assert.ok(calls >= 1);
  assert.equal(sessions.size, 1);
  assert.equal(await prisma.user.count({ where: { email: `session-${suffix}@example.com` } }), 1);
});

it("rejects array-form transactions before accepting eager query promises", async () => {
  await assert.rejects((new MongoPrisma(null) as unknown as { $transaction(v: unknown): Promise<unknown> }).$transaction([]), /Array-form transactions/);
  assert.ok(new TransactionUnavailableError() instanceof Error);
});

it("fails closed before callback writes on unsupported topology", async () => {
  const db = mongoose.connection.db!;
  const original = db.admin;
  let called = false;
  (db as unknown as { admin: () => unknown }).admin = () => ({ command: async () => ({ ok: 1 }) });
  try {
    await assert.rejects(prisma.$transaction(async () => { called = true; }), TransactionUnavailableError);
    assert.equal(called, false);
  } finally {
    (db as unknown as { admin: unknown }).admin = original;
  }
});

it("retries a labeled transient transaction without duplicate committed rows", async () => {
  const admin = mongoose.connection.db!.admin();
  let attempts = 0;
  await admin.command({ configureFailPoint: "failCommand", mode: { times: 1 }, data: {
    failCommands: ["insert"], errorCode: 251, errorLabels: ["TransientTransactionError"],
  } });
  try {
    await prisma.$transaction(async tx => {
      attempts++;
      assert.ok(tx.dbSession);
      await tx.user.create({ data: { name: "retry", email: `retry-${suffix}@example.com`, passwordHash: "x" } });
    });
  } finally {
    await admin.command({ configureFailPoint: "failCommand", mode: "off" });
  }
  assert.ok(attempts >= 2);
  assert.equal(await prisma.user.count({ where: { email: `retry-${suffix}@example.com` } }), 1);
});

it("retention service rolls back call and result redaction when its second write fails", async () => {
  const user = await prisma.user.create({ data: { name: "retention", email: `retention-${suffix}@example.com`, passwordHash: "x" } });
  const business = await prisma.business.create({ data: { ownerId: user.id, name: "retention" } });
  const agent = await prisma.agent.create({ data: { businessId: business.id, name: "retention agent" } });
  const lead = await prisma.lead.create({ data: { businessId: business.id, name: "lead", phone: `97${Date.now()}` } });
  const call = await prisma.call.create({ data: { businessId: business.id, leadId: lead.id, agentId: agent.id, status: CallStatus.ENDED, summary: "keep", createdAt: new Date("2020-01-01") } });
  await prisma.callResult.create({ data: { callId: call.id, summary: "keep" } });
  const model = MODEL_MAP.callResult as unknown as { updateMany: unknown };
  const original = model.updateMany as (...args: unknown[]) => unknown;
  model.updateMany = () => { throw new Error("second redaction failed"); };
  const previous = process.env.DATA_RETENTION_DAYS;
  process.env.DATA_RETENTION_DAYS = "1";
  try {
    await assert.rejects(runRetentionJob({ businessId: business.id, now: new Date("2026-01-01") }), /second redaction failed/);
  } finally {
    model.updateMany = original;
    if (previous === undefined) delete process.env.DATA_RETENTION_DAYS; else process.env.DATA_RETENTION_DAYS = previous;
  }
  assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: call.id } })).summary, "keep");
  assert.equal((await prisma.callResult.findFirstOrThrow({ where: { callId: call.id } })).summary, "keep");
});

it("registration rolls back its user when business creation fails", async () => {
  const model = MODEL_MAP.business as unknown as { create: unknown };
  const original = model.create as (...args: unknown[]) => unknown;
  model.create = () => { throw new Error("business create failed"); };
  const email = `registration-rollback-${suffix}@example.com`;
  try {
    await assert.rejects(registerAccount({ name: "rollback", email, password: "password123", businessName: "broken", ip: null }), /business create failed/);
  } finally { model.create = original; }
  assert.equal(await prisma.user.count({ where: { email } }), 0);
});

it("concurrent normalized registrations create one user and one business", async () => {
  const email = `registration-race-${suffix}@example.com`;
  const tracker = trackCommands();
  let outcomes: PromiseSettledResult<Awaited<ReturnType<typeof registerAccount>>>[];
  try {
    outcomes = await Promise.allSettled([
      withIsolatedRequest(() => registerAccount({ name: "one", email: email.toUpperCase(), password: "password123", businessName: "one", ip: null })),
      withIsolatedRequest(() => registerAccount({ name: "two", email, password: "password123", businessName: "two", ip: null })),
    ]);
  } finally {
    tracker.stop();
  }
  const fulfilled = outcomes.filter((outcome): outcome is PromiseFulfilledResult<Awaited<ReturnType<typeof registerAccount>>> => outcome.status === "fulfilled");
  const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
  assert.equal(fulfilled.length, 1, rejected.map((outcome) => {
    const error = outcome.reason as { name?: string; message?: string; code?: unknown; status?: unknown; stack?: string };
    return `${error?.name} status=${String(error?.status)} code=${String(error?.code)} ${error?.message}\n${error?.stack ?? ""}`;
  }).join("\n---\n"));
  assert.equal(rejected.length, 1);
  const duplicate = rejected[0].reason as { name?: string; status?: number; message?: string };
  assert.equal(duplicate.name, "ApiError");
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.message, "An account with this email already exists");
  const inserts = tracker.commands.filter((command) => command.name === "insert");
  assert.ok(inserts.length >= 2);
  assert.ok(inserts.every((command) => command.lsid && command.txn), "registration inserts stay inside a transaction");
  assert.equal(fulfilled[0].value.user.email, email);
  const users = await prisma.user.findMany({ where: { email }, include: { businesses: true } });
  assert.equal(users.length, 1);
  assert.equal(users[0].businesses.length, 1);
  assert.equal(users[0].businesses[0].id, fulfilled[0].value.business.id);
  assert.equal(await prisma.business.count({ where: { ownerId: users[0].id } }), 1);
});

it("keeps an unrelated business unchanged across rollback and transient retry", async () => {
  const userA = await prisma.user.create({ data: { name: "tenant-a", email: `tenant-a-${suffix}@example.com`, passwordHash: "x" } });
  const userB = await prisma.user.create({ data: { name: "tenant-b", email: `tenant-b-${suffix}@example.com`, passwordHash: "x" } });
  const businessA = await prisma.business.create({ data: { ownerId: userA.id, name: `A-${suffix}`, description: "stable-a" } });
  const businessB = await prisma.business.create({ data: { ownerId: userB.id, name: `B-${suffix}`, description: "stable-b" } });
  const phoneB = `960${String(Date.now()).slice(-7)}`;
  const leadB = await prisma.lead.create({ data: { businessId: businessB.id, name: `lead-b-${suffix}`, phone: phoneB } });
  const beforeB = await prisma.business.findUniqueOrThrow({ where: { id: businessB.id } });

  await assert.rejects(prisma.$transaction(async (tx) => {
    assert.ok(tx.dbSession);
    await tx.business.update({ where: { id: businessA.id }, data: { description: "rolled-back" } });
    throw new Error("rollback business A");
  }), /rollback business A/);
  assert.equal((await prisma.business.findUniqueOrThrow({ where: { id: businessA.id } })).description, "stable-a");

  const admin = mongoose.connection.db!.admin();
  let attempts = 0;
  await admin.command({
    configureFailPoint: "failCommand",
    mode: { times: 1 },
    data: { failCommands: ["update"], errorCode: 251, errorLabels: ["TransientTransactionError"] },
  });
  try {
    await prisma.$transaction(async (tx) => {
      attempts++;
      assert.ok(tx.dbSession);
      await tx.business.update({ where: { id: businessA.id }, data: { description: "retried-a" } });
    });
  } finally {
    await admin.command({ configureFailPoint: "failCommand", mode: "off" });
  }

  assert.ok(attempts >= 2);
  const afterA = await prisma.business.findUniqueOrThrow({ where: { id: businessA.id } });
  const afterB = await prisma.business.findUniqueOrThrow({ where: { id: businessB.id } });
  const afterLead = await prisma.lead.findUniqueOrThrow({ where: { id: leadB.id } });
  assert.equal(afterA.description, "retried-a");
  assert.equal(afterB.name, beforeB.name);
  assert.equal(afterB.description, "stable-b");
  assert.equal(afterB.ownerId, userB.id);
  assert.equal(String(afterB.updatedAt), String(beforeB.updatedAt));
  assert.equal(afterLead.name, leadB.name);
  assert.equal(afterLead.phone, phoneB);
  assert.equal(afterLead.businessId, businessB.id);
});

it("propagates one transaction session through relation and filter operations", async () => {
  const email = `relations-${suffix}@example.com`;
  const phone = `961${String(Date.now()).slice(-7)}`;
  const tracker = trackCommands();
  let expected = "";
  try {
    await prisma.$transaction(async (tx) => {
      expected = sessionHex(tx.dbSession);
      assert.ok(expected);
      const user = await tx.user.create({ data: { name: "relations", email, passwordHash: "x" } });
      const business = await tx.business.create({ data: { ownerId: user.id, name: `relations-${suffix}` } });
      const lead = await tx.lead.create({ data: { businessId: business.id, name: `lead-${suffix}`, phone } });
      const found = await tx.business.findMany({
        where: {
          OR: [
            { leads: { some: { name: lead.name } } },
            { owner: { is: { email } } },
          ],
          AND: [
            { id: business.id },
            { leads: { some: { phone } } },
          ],
        },
        include: { owner: true, leads: { where: { id: lead.id } } },
      });
      const total = await tx.business.count({
        where: {
          OR: [
            { owner: { is: { id: user.id } } },
            { leads: { some: { id: lead.id } } },
          ],
        },
      });
      assert.equal(found.length, 1);
      assert.equal(found[0].owner?.email, email);
      assert.equal(found[0].leads.length, 1);
      assert.equal(total, 1);
      const mine = tracker.commands.filter((command) => command.lsid === expected);
      assert.ok(mine.filter((command) => command.name === "find").length >= 2);
      assert.ok(mine.every((command) => command.txn && command.txn === mine[0].txn));
      assert.equal(tracker.overlap, 0);
    });
    const committedCommands = tracker.commands.filter((command) => command.lsid === expected);
    assert.ok(committedCommands.some((command) => command.name === "commitTransaction"));
    assert.ok(committedCommands.every((command) => command.txn && command.txn === committedCommands[0].txn));
    assert.equal(tracker.overlap, 0);
  } finally {
    tracker.stop();
  }
  const committed = await prisma.user.findMany({ where: { email }, include: { businesses: { include: { leads: true } } } });
  assert.equal(committed.length, 1);
  assert.equal(committed[0].businesses.length, 1);
  assert.equal(committed[0].businesses[0].leads.length, 1);
});
