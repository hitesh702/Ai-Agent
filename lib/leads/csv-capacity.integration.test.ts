import "@/lib/testing/require-launcher";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { SubscriptionStatus } from "@prisma/client";
import mongoose from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { activeHoldAmount, withLeadCapacity } from "@/lib/billing/capacity";
import { getUsageForBusiness } from "@/lib/billing/usage";
import { prisma } from "@/lib/db";
import { importCsvLeads } from "@/lib/leads/csv-import-service";

const suffix = `csv-cap-${Date.now()}`;
const businessIds: string[] = [];
const periodStart = new Date(Date.now() - 60 * 60 * 1000);
const periodEnd = new Date(Date.now() + 30 * 86_400_000);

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

function phone(index: number) {
  return `9${String(index).padStart(9, "0")}`;
}

function csv(rows: string[]) {
  return ["name,phone,email", ...rows].join("\n");
}

function row(name: string, index: number) {
  return `${name},${phone(index)},${name.toLowerCase()}@example.com`;
}

async function paidBusiness(name: string, subscription?: {
  status?: SubscriptionStatus;
  currentPeriodEnd?: Date;
}) {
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
      status: subscription?.status ?? SubscriptionStatus.ACTIVE,
      currentPeriodStart: periodStart,
      currentPeriodEnd: subscription?.currentPeriodEnd ?? periodEnd,
    },
  });
  return business.id;
}

async function fillLeads(businessId: string, count: number, start = 0) {
  if (count < 1) return;
  await prisma.lead.createMany({
    data: Array.from({ length: count }, (_, index) => ({
      businessId,
      name: `Existing ${start + index}`,
      phone: phone(start + index),
    })),
  });
}

async function accountedLeads(businessId: string) {
  const [stored, usage, held, committed] = await Promise.all([
    prisma.lead.count({ where: { businessId } }),
    getUsageForBusiness(businessId),
    activeHoldAmount(businessId, "leads"),
    committedLeadCapacity(businessId),
  ]);
  return { stored, usage: usage.leadsUsed, held, committed };
}

async function committedLeadCapacity(businessId: string) {
  const docs = await mongoose.model("UsageHold").find({ businessId, kind: "leads" }).lean();
  return docs.reduce((sum, doc) => sum + Number((doc as { committed?: number }).committed ?? 0), 0);
}

describe("CSV import capacity", () => {
  after(async () => {
    await prisma.business.deleteMany({ where: { id: { in: businessIds } } });
    await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
    await prisma.$disconnect();
  });

  it("imports a CSV and consumes only the inserted lead capacity", async () => {
    const businessId = await paidBusiness("success");
    const result = await importCsvLeads(businessId, csv([row("Asha", 1000), row("Bela", 1001)]), true);
    const account = await accountedLeads(businessId);
    assert.equal(result.imported, 2);
    assert.equal(result.duplicates, 0);
    assert.equal(account.stored, 2);
    assert.equal(account.usage, 2);
    assert.equal(account.held, 0);
    assert.equal(account.committed, 2);
  });

  it("imports a CSV that uses exactly the remaining lead capacity", async () => {
    const businessId = await paidBusiness("exact");
    await fillLeads(businessId, 98);
    const result = await importCsvLeads(businessId, csv([row("LastOne", 2000), row("LastTwo", 2001)]), true);
    const account = await accountedLeads(businessId);
    assert.equal(result.imported, 2);
    assert.equal(account.stored, 100);
    assert.equal(account.usage, 100);
    assert.equal(account.held, 0);
    assert.equal(account.committed, 100);
  });

  it("rejects a CSV that exceeds remaining lead capacity", async () => {
    const businessId = await paidBusiness("over");
    await fillLeads(businessId, 99);
    await assert.rejects(
      importCsvLeads(businessId, csv([row("OverOne", 3000), row("OverTwo", 3001)]), true),
      (error: unknown) => error instanceof ApiError && error.status === 402,
    );
    const account = await accountedLeads(businessId);
    assert.equal(account.stored, 99);
    assert.equal(account.usage, 99);
    assert.equal(account.held, 0);
  });

  it("lets only one of two concurrent CSV imports take the remaining capacity", async () => {
    const businessId = await paidBusiness("race");
    await fillLeads(businessId, 99);
    const results = await Promise.allSettled([
      importCsvLeads(businessId, csv([row("RaceA", 4000)]), true),
      importCsvLeads(businessId, csv([row("RaceB", 4001)]), true),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.filter((result) => result.status === "rejected").length, 1);
    const account = await accountedLeads(businessId);
    assert.equal(account.stored, 100);
    assert.equal(account.usage, 100);
    assert.equal(account.held, 0);
    assert.equal(account.committed, 100);
  });

  it("retries a transient transaction once without consuming capacity twice", async () => {
    const businessId = await paidBusiness("retry");
    await fillLeads(businessId, 97);
    const admin = mongoose.connection.db!.admin();
    await admin.command({
      configureFailPoint: "failCommand",
      mode: { times: 1 },
      data: { failCommands: ["insert"], errorCode: 251, errorLabels: ["TransientTransactionError"] },
    });
    try {
      const result = await importCsvLeads(businessId, csv([row("Retry", 5000)]), true);
      assert.equal(result.imported, 1);
    } finally {
      await admin.command({ configureFailPoint: "failCommand", mode: "off" });
    }
    const account = await accountedLeads(businessId);
    assert.equal(account.stored, 98);
    assert.equal(account.usage, 98);
    assert.equal(account.held, 0);
    assert.equal(account.committed, 98);
  });

  it("rolls back leads and capacity when insertion fails", async () => {
    const businessId = await paidBusiness("rollback");
    await fillLeads(businessId, 96);
    const admin = mongoose.connection.db!.admin();
    await admin.command({
      configureFailPoint: "failCommand",
      mode: { times: 1 },
      data: { failCommands: ["insert"], errorCode: 121 },
    });
    try {
      await assert.rejects(importCsvLeads(businessId, csv([row("Broken", 6000)]), true));
    } finally {
      await admin.command({ configureFailPoint: "failCommand", mode: "off" });
    }
    const account = await accountedLeads(businessId);
    assert.equal(account.stored, 96);
    assert.equal(account.usage, 96);
    assert.equal(account.held, 0);
    assert.equal(account.committed <= 96, true);
  });

  it("does not reserve capacity for duplicate or invalid CSV rows", async () => {
    const businessId = await paidBusiness("mixed");
    await fillLeads(businessId, 1, 7000);
    const result = await importCsvLeads(
      businessId,
      csv([
        row("Valid", 7001),
        "No,123,bad-email",
        `${row("Copy", 7001).replace("Copy", "Again")}`,
        `Existing,${phone(7000)},exists@example.com`,
      ]),
      true,
    );
    const account = await accountedLeads(businessId);
    assert.equal(result.imported, 1);
    assert.equal(result.invalid, 1);
    assert.equal(result.duplicates, 2);
    assert.equal(account.stored, 2);
    assert.equal(account.usage, 2);
    assert.equal(account.held, 0);
    assert.equal(account.committed, 2);
  });

  it("does not consume capacity when a repeated import is entirely duplicate", async () => {
    const businessId = await paidBusiness("repeat");
    const file = csv([row("Once", 8000)]);
    const first = await importCsvLeads(businessId, file, true);
    const second = await importCsvLeads(businessId, file, true);
    const account = await accountedLeads(businessId);
    assert.equal(first.imported, 1);
    assert.equal(second.imported, 0);
    assert.equal(second.duplicates, 1);
    assert.equal(account.stored, 1);
    assert.equal(account.usage, 1);
    assert.equal(account.held, 0);
    assert.equal(account.committed, 1);
  });

  it("rejects CSV imports when the subscription is expired or inactive", async () => {
    const expired = await paidBusiness("expired", { currentPeriodEnd: new Date(Date.now() - 60_000) });
    const cancelled = await paidBusiness("cancelled", { status: SubscriptionStatus.CANCELLED });
    const file = csv([row("Nope", 9000)]);
    await assert.rejects(importCsvLeads(expired, file, true), (error: unknown) => error instanceof ApiError && error.status === 402);
    await assert.rejects(importCsvLeads(cancelled, csv([row("Nope", 9001)]), true), (error: unknown) => error instanceof ApiError && error.status === 402);
    assert.equal(await prisma.lead.count({ where: { businessId: { in: [expired, cancelled] } } }), 0);
    assert.equal(await activeHoldAmount(expired, "leads") + await activeHoldAmount(cancelled, "leads"), 0);
  });

  it("does not apply one business's leads or capacity to another business", async () => {
    const full = await paidBusiness("tenant-full");
    const open = await paidBusiness("tenant-open");
    await fillLeads(full, 100, 10000);
    await prisma.lead.create({
      data: { businessId: open, name: "Private", phone: phone(11000) },
    });
    await assert.rejects(
      importCsvLeads(full, csv([row("Blocked", 11001)]), true),
      (error: unknown) => error instanceof ApiError && error.status === 402,
    );
    const imported = await importCsvLeads(open, csv([row("SharedNumber", 10000), row("OpenLead", 11002)]), true);
    assert.equal(imported.imported, 2);
    assert.equal(imported.duplicates, 0);
    assert.equal(await prisma.lead.count({ where: { businessId: full } }), 100);
    assert.equal(await prisma.lead.count({ where: { businessId: open } }), 3);
    const fullAccount = await accountedLeads(full);
    const openAccount = await accountedLeads(open);
    assert.equal(fullAccount.held, 0);
    assert.equal(openAccount.stored, 3);
    assert.equal(openAccount.usage, 3);
    assert.equal(openAccount.committed, 3);
  });

  it("uses one transaction session for capacity reservation and lead insertion", async () => {
    const businessId = await paidBusiness("session");
    const tracker = trackCommands();
    try {
      const result = await importCsvLeads(businessId, csv([row("Session", 12000)]), true);
      assert.equal(result.imported, 1);
      const transactional = tracker.commands.filter((command) => command.txn);
      const attempts = new Map<string, typeof transactional>();
      for (const command of transactional) {
        const attempt = attempts.get(command.txn) ?? [];
        attempt.push(command);
        attempts.set(command.txn, attempt);
      }
      const readsOf = (commands: typeof transactional) =>
        commands.filter((command) => command.name === "find" || command.name === "aggregate" || command.name === "count");
      // Creating the period usage row inside a transaction can make the server
      // abort once and retry. Every attempt that inserts must have reserved on
      // that same session, and only one lead may remain.
      const inserting = [...attempts.values()].filter((commands) => commands.some((command) => command.name === "insert"));
      assert.ok(inserting.length >= 1);
      for (const commands of inserting) {
        assert.ok(readsOf(commands).length >= 3, "capacity reads left the insertion attempt");
      }
      assert.equal(new Set(transactional.map((command) => command.lsid)).size, 1);
      assert.equal(tracker.overlap, 0);
      const account = await accountedLeads(businessId);
      assert.equal(account.stored, 1);
      assert.equal(account.usage, 1);
      assert.equal(account.held, 0);
      assert.equal(account.committed, 1);
    } finally {
      tracker.stop();
    }
  });

  it("lets CSV import and manual lead creation share one capacity limit", async () => {
    const businessId = await paidBusiness("mixed-write");
    await fillLeads(businessId, 99, 13000);
    const results = await Promise.allSettled([
      importCsvLeads(businessId, csv([row("FromCsv", 14000)]), true),
      withLeadCapacity(businessId, 1, () => prisma.lead.create({
        data: { businessId, name: "FromForm", phone: phone(14001) },
      })),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.filter((result) => result.status === "rejected").length, 1);
    const account = await accountedLeads(businessId);
    assert.equal(account.stored, 100);
    assert.equal(account.usage, 100);
    assert.equal(account.held, 0);
    assert.equal(account.committed, 100);
  });
});
