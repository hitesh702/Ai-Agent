import "@/lib/testing/require-launcher";
/**
 * Razorpay webhook tests with synthetic rows. No live payment is created.
 * Run with npm run test:integration
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { SubscriptionStatus, type PrismaClient } from "@prisma/client";
import { prisma } from "../db";
import { handleRazorpayWebhook } from "./razorpay/webhook-handler";

const suffix = `rzp-${Date.now()}`;
const secret = `whsec-${suffix}`;
const planId = `plan_${suffix}`;
const periodStart = Math.floor(Date.parse("2026-10-01T00:00:00.000Z") / 1000);
const periodEnd = Math.floor(Date.parse("2026-11-01T00:00:00.000Z") / 1000);

const saved = {
  RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
  RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
  RAZORPAY_STARTER_PLAN_ID: process.env.RAZORPAY_STARTER_PLAN_ID,
};

let businessA = "";
let businessB = "";

function restore(name: keyof typeof saved) {
  const value = saved[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function signature(raw: string, key = secret) {
  return createHmac("sha256", key).update(raw).digest("hex");
}

function eventBody(input: {
  event: string;
  subscriptionId: string;
  businessId: string;
  paymentStatus?: string;
  subscriptionStatus?: string;
  amount?: number;
  plan?: string;
  currentEnd?: number;
}) {
  return JSON.stringify({
    event: input.event,
    payload: {
      subscription: {
        entity: {
          id: input.subscriptionId,
          status: input.subscriptionStatus ?? "active",
          plan_id: input.plan ?? planId,
          current_start: periodStart,
          current_end: input.currentEnd ?? periodEnd,
          notes: { businessId: input.businessId },
        },
      },
      payment: {
        entity: {
          id: `pay_${input.subscriptionId}`,
          status: input.paymentStatus ?? "captured",
          amount: input.amount ?? 59900,
          currency: "INR",
          order_id: `order_${input.subscriptionId}`,
          subscription_id: input.subscriptionId,
        },
      },
    },
  });
}

function requestFor(raw: string, eventId: string, headerSignature = signature(raw)) {
  return new Request("http://localhost/api/webhooks/razorpay", {
    method: "POST",
    body: raw,
    headers: {
      "x-razorpay-signature": headerSignature,
      "x-razorpay-event-id": eventId,
    },
  });
}

async function pending(businessId: string, providerSubscriptionId: string) {
  return prisma.subscription.create({
    data: {
      businessId,
      plan: "STARTER",
      status: SubscriptionStatus.PENDING,
      providerSubscriptionId,
    },
  });
}

describe("Razorpay webhook", { concurrency: false }, () => {
  before(async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.RAZORPAY_KEY_SECRET = `key-${suffix}`;
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const ownerA = await prisma.user.create({
      data: { name: "A", email: `a-${suffix}@example.com`, passwordHash: "x" },
    });
    const ownerB = await prisma.user.create({
      data: { name: "B", email: `b-${suffix}@example.com`, passwordHash: "x" },
    });
    businessA = (await prisma.business.create({ data: { ownerId: ownerA.id, name: `A ${suffix}` } })).id;
    businessB = (await prisma.business.create({ data: { ownerId: ownerB.id, name: `B ${suffix}` } })).id;
  });

  after(async () => {
    restore("RAZORPAY_WEBHOOK_SECRET");
    restore("RAZORPAY_KEY_SECRET");
    restore("RAZORPAY_STARTER_PLAN_ID");
    await prisma.rateLimit.deleteMany({ where: { key: { contains: suffix } } });
    await prisma.business.deleteMany({ where: { id: { in: [businessA, businessB] } } });
    await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
    await prisma.$disconnect();
  });

  it("activates only the subscription that belongs to the noted business", async () => {
    const subscriptionId = `sub_ok_${suffix}`;
    const owned = await pending(businessA, subscriptionId);
    const other = await pending(businessB, `sub_other_${suffix}`);
    const raw = eventBody({
      event: "subscription.activated",
      subscriptionId,
      businessId: businessA,
    });
    const response = await handleRazorpayWebhook(
      requestFor(raw, `evt-ok-${suffix}`),
    );

    assert.equal(response.status, 200);
    const savedA = await prisma.subscription.findUniqueOrThrow({ where: { id: owned.id } });
    const savedB = await prisma.subscription.findUniqueOrThrow({ where: { id: other.id } });
    assert.equal(savedA.status, SubscriptionStatus.ACTIVE);
    assert.equal(savedA.businessId, businessA);
    assert.equal(savedA.currentPeriodStart?.toISOString(), "2026-10-01T00:00:00.000Z");
    assert.equal(savedA.currentPeriodEnd?.toISOString(), "2026-11-01T00:00:00.000Z");
    assert.equal(savedB.status, SubscriptionStatus.PENDING);
    assert.equal(savedB.businessId, businessB);
  });

  it("rejects an invalid signature, a modified body, and a signature from the key secret", async () => {
    const subscriptionId = `sub_bad_${suffix}`;
    const row = await pending(businessA, subscriptionId);
    const raw = eventBody({
      event: "subscription.activated",
      subscriptionId,
      businessId: businessA,
    });

    const invalid = await handleRazorpayWebhook(
      requestFor(raw, `evt-bad-${suffix}`, "ab".repeat(32)),
    );
    const modified = await handleRazorpayWebhook(
      requestFor(raw.replace("59900", "100"), `evt-mod-${suffix}`, signature(raw)),
    );
    const keySecret = await handleRazorpayWebhook(
      requestFor(raw, `evt-key-${suffix}`, signature(raw, `key-${suffix}`)),
    );

    assert.equal(invalid.status, 400);
    assert.equal(modified.status, 400);
    assert.equal(keySecret.status, 400);
    assert.doesNotMatch(await invalid.text(), new RegExp(secret));
    const savedRow = await prisma.subscription.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(savedRow.status, SubscriptionStatus.PENDING);
  });

  it("fails closed when the webhook secret is missing", async () => {
    const subscriptionId = `sub_nosecret_${suffix}`;
    const row = await pending(businessA, subscriptionId);
    const raw = eventBody({
      event: "subscription.activated",
      subscriptionId,
      businessId: businessA,
    });
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    try {
      const response = await handleRazorpayWebhook(
        requestFor(raw, `evt-nosecret-${suffix}`, signature(raw)),
      );
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error, "Webhook is not configured");
    } finally {
      process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    }
    const savedRow = await prisma.subscription.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(savedRow.status, SubscriptionStatus.PENDING);
  });

  it("does not activate a subscription for a different business or a failed payment", async () => {
    const subscriptionId = `sub_owner_${suffix}`;
    const row = await pending(businessA, subscriptionId);
    const mismatch = eventBody({
      event: "subscription.activated",
      subscriptionId,
      businessId: businessB,
    });
    const mismatchResponse = await handleRazorpayWebhook(
      requestFor(mismatch, `evt-owner-${suffix}`),
    );
    assert.equal(mismatchResponse.status, 200);

    const failed = eventBody({
      event: "payment.failed",
      subscriptionId,
      businessId: businessA,
      paymentStatus: "failed",
      subscriptionStatus: "pending",
    });
    const failedResponse = await handleRazorpayWebhook(
      requestFor(failed, `evt-failed-${suffix}`),
    );
    assert.equal(failedResponse.status, 200);

    const savedRow = await prisma.subscription.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(savedRow.status, SubscriptionStatus.PENDING);
    assert.equal(savedRow.currentPeriodStart, null);
  });

  it("treats a duplicate event as already handled and lets a failed attempt retry", async () => {
    const subscriptionId = `sub_retry_${suffix}`;
    const row = await pending(businessA, subscriptionId);
    const raw = eventBody({
      event: "subscription.charged",
      subscriptionId,
      businessId: businessA,
    });
    const eventId = `evt-retry-${suffix}`;

    delete process.env.RAZORPAY_STARTER_PLAN_ID;
    const blocked = await handleRazorpayWebhook(requestFor(raw, eventId));
    assert.equal(blocked.status, 503);
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;

    const claimed = await prisma.rateLimit.findUnique({ where: { key: `rzp:${eventId}` } });
    assert.equal(claimed, null);
    const stillPending = await prisma.subscription.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(stillPending.status, SubscriptionStatus.PENDING);

    const first = await handleRazorpayWebhook(requestFor(raw, eventId));
    assert.equal(first.status, 200);
    assert.equal((await first.json()).duplicate, undefined);
    const second = await handleRazorpayWebhook(requestFor(raw, eventId));
    assert.equal(second.status, 200);
    assert.equal((await second.json()).duplicate, true);

    const activated = await prisma.subscription.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(activated.status, SubscriptionStatus.ACTIVE);
    assert.equal(activated.currentPeriodEnd?.toISOString(), "2026-11-01T00:00:00.000Z");
  });

  it("releases the event claim when the subscription write fails", async () => {
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const keys = new Set<string>();
    let writes = 0;
    const db = {
      rateLimit: {
        create: async ({ data }: { data: { key: string } }) => {
          if (keys.has(data.key)) {
            const error = new Error("duplicate") as Error & { code: string };
            error.code = "P2002";
            throw error;
          }
          keys.add(data.key);
        },
        delete: async ({ where }: { where: { key: string } }) => {
          keys.delete(where.key);
        },
      },
      subscription: {
        findFirst: async () => ({
          id: "local-retry",
          businessId: businessA,
          plan: "STARTER",
          status: SubscriptionStatus.PENDING,
          providerSubscriptionId: `sub_write_${suffix}`,
          providerCustomerId: null,
          currentPeriodStart: null,
          currentPeriodEnd: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
        updateMany: async () => {
          writes += 1;
          if (writes === 1) throw new Error("write failed");
          return { count: 1 };
        },
      },
    } as unknown as PrismaClient;

    const raw = eventBody({
      event: "subscription.activated",
      subscriptionId: `sub_write_${suffix}`,
      businessId: businessA,
    });
    const eventId = `evt-write-${suffix}`;
    const failed = await handleRazorpayWebhook(requestFor(raw, eventId), db);
    assert.equal(failed.status, 500);
    assert.equal(keys.size, 0);

    const retried = await handleRazorpayWebhook(requestFor(raw, eventId), db);
    assert.equal(retried.status, 200);
    assert.equal(writes, 2);
    assert.equal(keys.size, 1);
  });

  it("rejects the wrong amount and the wrong plan id", async () => {
    const subscriptionId = `sub_amount_${suffix}`;
    const row = await pending(businessA, subscriptionId);
    const wrongAmount = eventBody({
      event: "subscription.charged",
      subscriptionId,
      businessId: businessA,
      amount: 100,
    });
    const wrongPlan = eventBody({
      event: "subscription.charged",
      subscriptionId,
      businessId: businessA,
      plan: `plan_other_${suffix}`,
    });
    assert.equal((await handleRazorpayWebhook(requestFor(wrongAmount, `evt-amt-${suffix}`))).status, 200);
    assert.equal((await handleRazorpayWebhook(requestFor(wrongPlan, `evt-plan-${suffix}`))).status, 200);
    const saved = await prisma.subscription.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(saved.status, SubscriptionStatus.PENDING);
    assert.equal(saved.currentPeriodEnd, null);
  });

  it("extends a renewal and ignores an older period", async () => {
    const subscriptionId = `sub_renew_${suffix}`;
    const row = await pending(businessA, subscriptionId);
    const firstEnd = Math.floor(Date.parse("2026-11-01T00:00:00.000Z") / 1000);
    const nextEnd = Math.floor(Date.parse("2026-12-01T00:00:00.000Z") / 1000);
    const olderEnd = Math.floor(Date.parse("2026-10-15T00:00:00.000Z") / 1000);
    const first = await handleRazorpayWebhook(
      requestFor(
        eventBody({ event: "subscription.activated", subscriptionId, businessId: businessA, currentEnd: firstEnd }),
        `evt-renew-1-${suffix}`,
      ),
    );
    const second = await handleRazorpayWebhook(
      requestFor(
        eventBody({ event: "subscription.charged", subscriptionId, businessId: businessA, currentEnd: nextEnd }),
        `evt-renew-2-${suffix}`,
      ),
    );
    const stale = await handleRazorpayWebhook(
      requestFor(
        eventBody({ event: "subscription.charged", subscriptionId, businessId: businessA, currentEnd: olderEnd }),
        `evt-renew-3-${suffix}`,
      ),
    );
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(stale.status, 200);
    const saved = await prisma.subscription.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(saved.status, SubscriptionStatus.ACTIVE);
    assert.equal(saved.currentPeriodEnd?.toISOString(), "2026-12-01T00:00:00.000Z");
  });

  it("cancels on subscription.cancelled and does not let a later charge reopen it", async () => {
    const subscriptionId = `sub_cancel_${suffix}`;
    const row = await pending(businessA, subscriptionId);
    await handleRazorpayWebhook(
      requestFor(
        eventBody({ event: "subscription.activated", subscriptionId, businessId: businessA }),
        `evt-cancel-on-${suffix}`,
      ),
    );
    const cancelled = await handleRazorpayWebhook(
      requestFor(
        eventBody({
          event: "subscription.cancelled",
          subscriptionId,
          businessId: businessA,
          subscriptionStatus: "cancelled",
        }),
        `evt-cancel-${suffix}`,
      ),
    );
    const replay = await handleRazorpayWebhook(
      requestFor(
        eventBody({ event: "subscription.charged", subscriptionId, businessId: businessA }),
        `evt-cancel-late-${suffix}`,
      ),
    );
    assert.equal(cancelled.status, 200);
    assert.equal(replay.status, 200);
    const saved = await prisma.subscription.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(saved.status, SubscriptionStatus.CANCELLED);
  });

  it("marks a halted subscription past due without activating a failed payment", async () => {
    const subscriptionId = `sub_halt_${suffix}`;
    const row = await pending(businessA, subscriptionId);
    await handleRazorpayWebhook(
      requestFor(
        eventBody({ event: "subscription.activated", subscriptionId, businessId: businessA }),
        `evt-halt-on-${suffix}`,
      ),
    );
    const failed = await handleRazorpayWebhook(
      requestFor(
        eventBody({
          event: "payment.failed",
          subscriptionId,
          businessId: businessA,
          paymentStatus: "failed",
        }),
        `evt-halt-fail-${suffix}`,
      ),
    );
    const halted = await handleRazorpayWebhook(
      requestFor(
        eventBody({
          event: "subscription.halted",
          subscriptionId,
          businessId: businessA,
          subscriptionStatus: "halted",
        }),
        `evt-halt-${suffix}`,
      ),
    );
    assert.equal(failed.status, 200);
    assert.equal(halted.status, 200);
    const saved = await prisma.subscription.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(saved.status, SubscriptionStatus.PAST_DUE);
    assert.equal(saved.currentPeriodEnd?.toISOString(), "2026-11-01T00:00:00.000Z");
  });

  it("logs receipt, verification, and outcome without secrets or payment details", async () => {
    const lines: string[] = [];
    const original = { info: console.info, warn: console.warn, error: console.error };
    const record = (value: unknown) => {
      lines.push(String(value));
    };
    console.info = record as typeof console.info;
    console.warn = record as typeof console.warn;
    console.error = record as typeof console.error;

    const paymentMarker = `pay_marker_${suffix}`;
    const subscriptionId = `sub_log_${suffix}`;
    const eventId = `evt-log-${suffix}`;
    const raw = eventBody({
      event: "subscription.activated",
      subscriptionId,
      businessId: businessA,
    }).replace(`pay_${subscriptionId}`, paymentMarker);
    const headerSignature = signature(raw);
    const keys = new Set<string>();
    let failWrite = false;
    const db = {
      rateLimit: {
        create: async ({ data }: { data: { key: string } }) => {
          if (keys.has(data.key)) {
            const error = new Error("duplicate") as Error & { code: string };
            error.code = "P2002";
            throw error;
          }
          keys.add(data.key);
        },
        delete: async ({ where }: { where: { key: string } }) => {
          keys.delete(where.key);
        },
      },
      subscription: {
        findFirst: async () => ({
          id: "local-log",
          businessId: businessA,
          plan: "STARTER",
          status: SubscriptionStatus.PENDING,
          providerSubscriptionId: subscriptionId,
          providerCustomerId: null,
          currentPeriodStart: null,
          currentPeriodEnd: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
        updateMany: async () => {
          if (failWrite) throw new Error("write failed");
          return { count: 1 };
        },
      },
    } as unknown as PrismaClient;

    function logged() {
      return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    }

    try {
      const accepted = await handleRazorpayWebhook(requestFor(raw, eventId, headerSignature), db);
      const duplicate = await handleRazorpayWebhook(requestFor(raw, eventId, headerSignature), db);
      assert.equal(accepted.status, 200);
      assert.equal(duplicate.status, 200);

      const invalidSignature = "ab".repeat(32);
      const rejected = await handleRazorpayWebhook(
        requestFor(raw, `evt-log-bad-${suffix}`, invalidSignature),
        db,
      );
      assert.equal(rejected.status, 400);

      failWrite = true;
      const failed = await handleRazorpayWebhook(
        requestFor(raw, `evt-log-fail-${suffix}`, headerSignature),
        db,
      );
      assert.equal(failed.status, 500);

      const entries = logged();
      const received = entries.filter((entry) => entry.event === "webhook.received");
      const processed = entries.find((entry) => entry.event === "webhook.completed" && entry.outcome === "processed");
      const replay = entries.find((entry) => entry.event === "webhook.completed" && entry.outcome === "duplicate");
      const invalid = entries.find((entry) => entry.reason === "bad_signature");
      const processingFailed = entries.find((entry) => entry.reason === "processing_failed");

      assert.ok(received.length >= 4);
      assert.equal(processed?.eventId, eventId);
      assert.equal(processed?.eventType, "subscription.activated");
      assert.equal(processed?.signatureResult, "valid");
      assert.equal(processed?.status, 200);
      assert.equal(replay?.signatureResult, "valid");
      assert.equal(replay?.status, 200);
      assert.equal(invalid?.signatureResult, "invalid");
      assert.equal(invalid?.outcome, "rejected");
      assert.equal(invalid?.status, 400);
      assert.equal(invalid?.eventType, null);
      assert.equal(processingFailed?.signatureResult, "valid");
      assert.equal(processingFailed?.outcome, "failed");
      assert.equal(processingFailed?.status, 500);

      const combined = lines.join("\n");
      assert.equal(combined.includes(secret), false);
      assert.equal(combined.includes(headerSignature), false);
      assert.equal(combined.includes(invalidSignature), false);
      assert.equal(combined.includes(paymentMarker), false);
      assert.equal(combined.includes("59900"), false);
      assert.equal(combined.includes(subscriptionId), false);
    } finally {
      console.info = original.info;
      console.warn = original.warn;
      console.error = original.error;
    }
  });

  it("does not let a test subscription become active while Live Mode is selected", async () => {
    const previousEnv = process.env.RAZORPAY_ENV;
    const previousKey = process.env.RAZORPAY_KEY_ID;
    const previousLive = process.env.RAZORPAY_LIVE_STARTER_PLAN_ID;
    process.env.RAZORPAY_ENV = "live";
    process.env.RAZORPAY_KEY_ID = "rzp_live_example";
    process.env.RAZORPAY_LIVE_STARTER_PLAN_ID = `plan_Live${suffix.replace(/[^A-Za-z0-9]/g, "")}`;
    try {
      const liveId = `sub_live_${suffix}`;
      const testRow = await prisma.subscription.create({
        data: {
          businessId: businessA,
          plan: "STARTER",
          status: SubscriptionStatus.PENDING,
          providerSubscriptionId: `sub_oldtest_${suffix}`,
          paymentEnvironment: "test",
        },
      });
      const liveRow = await prisma.subscription.create({
        data: {
          businessId: businessA,
          plan: "STARTER",
          status: SubscriptionStatus.PENDING,
          providerSubscriptionId: liveId,
          paymentEnvironment: "live",
        },
      });
      const ignored = eventBody({
        event: "subscription.activated",
        subscriptionId: testRow.providerSubscriptionId!,
        businessId: businessA,
        plan: planId,
      });
      await handleRazorpayWebhook(requestFor(ignored, `evt-testmode-${suffix}`));
      const stillPending = await prisma.subscription.findUniqueOrThrow({ where: { id: testRow.id } });
      assert.equal(stillPending.status, SubscriptionStatus.PENDING);

      const activated = eventBody({
        event: "subscription.activated",
        subscriptionId: liveId,
        businessId: businessA,
        plan: process.env.RAZORPAY_LIVE_STARTER_PLAN_ID,
      });
      const response = await handleRazorpayWebhook(requestFor(activated, `evt-livemode-${suffix}`));
      assert.equal(response.status, 200);
      const saved = await prisma.subscription.findUniqueOrThrow({ where: { id: liveRow.id } });
      assert.equal(saved.status, SubscriptionStatus.ACTIVE);
      assert.equal(saved.paymentEnvironment, "live");
    } finally {
      if (previousEnv === undefined) delete process.env.RAZORPAY_ENV;
      else process.env.RAZORPAY_ENV = previousEnv;
      if (previousKey === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = previousKey;
      if (previousLive === undefined) delete process.env.RAZORPAY_LIVE_STARTER_PLAN_ID;
      else process.env.RAZORPAY_LIVE_STARTER_PLAN_ID = previousLive;
    }
  });
});
