/**
 * Razorpay activation rules with an in-memory subscription row.
 * No live payment, no webhook delivery, and no MongoDB connection.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import { SubscriptionStatus, type PrismaClient } from "@prisma/client";
import { activationMessage } from "./razorpay/checkout-result";
import { handleRazorpayWebhook } from "./razorpay/webhook-handler";

const secret = "whsec-activation-unit-test";
const planId = "plan_starter_unit";
const businessId = "biz-unit";
const subscriptionId = "sub_unit";

const saved = {
  RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
  RAZORPAY_STARTER_PLAN_ID: process.env.RAZORPAY_STARTER_PLAN_ID,
};

function restore(name: keyof typeof saved) {
  const value = saved[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function signature(raw: string) {
  return createHmac("sha256", secret).update(raw).digest("hex");
}

type Row = {
  id: string;
  businessId: string;
  plan: string;
  status: SubscriptionStatus;
  providerSubscriptionId: string;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
};

function memory(status: SubscriptionStatus = SubscriptionStatus.PENDING) {
  const row: Row = {
    id: "local-unit",
    businessId,
    plan: "STARTER",
    status,
    providerSubscriptionId: subscriptionId,
    currentPeriodStart: null,
    currentPeriodEnd: null,
  };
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
        ...row,
        providerCustomerId: null,
        createdAt: new Date("2026-10-01T00:00:00.000Z"),
        updatedAt: new Date("2026-10-01T00:00:00.000Z"),
      }),
      updateMany: async ({
        data,
      }: {
        data: { status?: SubscriptionStatus; currentPeriodStart?: Date; currentPeriodEnd?: Date };
      }) => {
        if (row.status === SubscriptionStatus.CANCELLED) return { count: 0 };
        writes += 1;
        if (data.status) row.status = data.status;
        if (data.currentPeriodStart) row.currentPeriodStart = data.currentPeriodStart;
        if (data.currentPeriodEnd) row.currentPeriodEnd = data.currentPeriodEnd;
        return { count: 1 };
      },
    },
    business: { findUnique: async () => null },
    user: { findUnique: async () => null },
  } as unknown as PrismaClient;
  return { db, row, writes: () => writes };
}

function body(input: {
  event: string;
  paymentStatus?: string;
  subscriptionStatus?: string;
  amount?: number;
  currency?: string;
  orderId?: string;
  linkedOrderId?: string | null;
  orderStatus?: string;
  orderAmount?: number;
  paymentSubscriptionId?: string | null;
  notedBusinessId?: string | null;
  plan?: string;
  currentStart?: number;
  currentEnd?: number;
  omitPeriod?: boolean;
}) {
  const orderId = input.orderId ?? "order_unit";
  return JSON.stringify({
    event: input.event,
    payload: {
      subscription: {
        entity: {
          id: subscriptionId,
          status: input.subscriptionStatus ?? "active",
          plan_id: input.plan ?? planId,
          ...(input.omitPeriod
            ? {}
            : {
                current_start: input.currentStart ?? 1_759_276_800,
                current_end: input.currentEnd ?? 1_761_955_200,
              }),
          notes: input.notedBusinessId === null ? {} : { businessId: input.notedBusinessId ?? businessId },
        },
      },
      payment: {
        entity: {
          id: "pay_unit",
          status: input.paymentStatus ?? "captured",
          amount: input.amount ?? 59900,
          currency: input.currency ?? "INR",
          order_id: orderId,
          subscription_id:
            input.paymentSubscriptionId === undefined ? subscriptionId : input.paymentSubscriptionId,
        },
      },
      ...(input.linkedOrderId === null
        ? {}
        : {
            order: {
              entity: {
                id: input.linkedOrderId ?? orderId,
                status: input.orderStatus ?? "paid",
                amount: input.orderAmount ?? input.amount ?? 59900,
                currency: input.currency ?? "INR",
              },
            },
          }),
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

async function post(store: ReturnType<typeof memory>, raw: string, eventId: string, headerSignature?: string) {
  return handleRazorpayWebhook(requestFor(raw, eventId, headerSignature), store.db, {
    reconcileRefund: async (paymentId) => {
      if (!paymentId) throw new Error("Refund webhook is missing the payment id");
    },
  });
}

describe("Razorpay activation", () => {
  afterEach(() => {
    restore("RAZORPAY_WEBHOOK_SECRET");
    restore("RAZORPAY_STARTER_PLAN_ID");
  });

  it("does not activate an authorized payment, even when the body says captured", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const store = memory();
    const authorized = await post(
      store,
      body({ event: "payment.authorized", paymentStatus: "authorized", subscriptionStatus: "authenticated" }),
      "evt-authorized",
    );
    const disguised = await post(
      store,
      body({ event: "payment.authorized", paymentStatus: "captured" }),
      "evt-authorized-disguised",
    );
    const charged = await post(
      store,
      body({ event: "subscription.charged", paymentStatus: "authorized", subscriptionStatus: "authenticated" }),
      "evt-charged-authorized",
    );
    assert.equal(authorized.status, 200);
    assert.equal(disguised.status, 200);
    assert.equal(charged.status, 200);
    assert.equal(store.row.status, SubscriptionStatus.PENDING);
    assert.equal(store.row.currentPeriodStart, null);
    assert.equal(store.row.currentPeriodEnd, null);
    assert.equal(store.writes(), 0);
  });

  it("activates payment.captured and order.paid only when the relationships match", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const captured = memory();
    const capturedResponse = await post(
      captured,
      body({ event: "payment.captured", subscriptionStatus: "authenticated" }),
      "evt-captured",
    );
    assert.equal(capturedResponse.status, 200);
    assert.equal(captured.row.status, SubscriptionStatus.ACTIVE);
    assert.equal(captured.row.currentPeriodStart?.toISOString(), "2025-10-01T00:00:00.000Z");
    assert.equal(captured.row.currentPeriodEnd?.toISOString(), "2025-11-01T00:00:00.000Z");

    const paid = memory();
    const paidResponse = await post(paid, body({ event: "order.paid", subscriptionStatus: "created" }), "evt-paid");
    assert.equal(paidResponse.status, 200);
    assert.equal(paid.row.status, SubscriptionStatus.ACTIVE);
  });

  it("does not activate failed, refunded, cancelled, or unknown events", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const store = memory();
    await post(store, body({ event: "payment.captured", omitPeriod: true }), "evt-missing-period");
    assert.equal(store.row.status, SubscriptionStatus.PENDING);
    await post(store, body({ event: "payment.failed", paymentStatus: "failed" }), "evt-failed");
    await post(store, body({ event: "subscription.cancelled", subscriptionStatus: "cancelled" }), "evt-cancelled");
    await post(store, body({ event: "invoice.paid" }), "evt-unknown");
    assert.notEqual(store.row.status, SubscriptionStatus.ACTIVE);
    assert.equal(store.row.currentPeriodStart, null);
    assert.equal(store.row.currentPeriodEnd, null);
  });

  it("cancels on refund and does not let a later capture reactivate it", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const store = memory(SubscriptionStatus.ACTIVE);
    store.row.currentPeriodStart = new Date("2025-10-01T00:00:00.000Z");
    store.row.currentPeriodEnd = new Date("2025-11-01T00:00:00.000Z");
    const refunded = await post(
      store,
      body({ event: "payment.refunded", paymentStatus: "refunded" }),
      "evt-refund",
    );
    const replay = await post(store, body({ event: "payment.captured" }), "evt-refund-late");
    assert.equal(refunded.status, 200);
    assert.equal(replay.status, 200);
    assert.equal(store.row.status, SubscriptionStatus.CANCELLED);
    assert.equal(store.row.currentPeriodStart?.toISOString(), "2025-10-01T00:00:00.000Z");
    assert.equal(store.row.currentPeriodEnd?.toISOString(), "2025-11-01T00:00:00.000Z");
  });

  it("applies one captured event once and ignores the duplicate", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const store = memory();
    const raw = body({ event: "payment.captured" });
    const first = await post(store, raw, "evt-dup");
    const second = await post(store, raw, "evt-dup");
    assert.equal(first.status, 200);
    assert.equal((await second.json()).duplicate, true);
    assert.equal(store.row.status, SubscriptionStatus.ACTIVE);
    assert.equal(store.row.currentPeriodEnd?.toISOString(), "2025-11-01T00:00:00.000Z");
    assert.equal(store.writes(), 1);
  });

  it("rejects an invalid signature before any subscription write", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const store = memory();
    const raw = body({ event: "payment.captured" });
    const response = await post(store, raw, "evt-bad-signature", "ab".repeat(32));
    assert.equal(response.status, 400);
    assert.equal(store.row.status, SubscriptionStatus.PENDING);
    assert.equal(store.writes(), 0);
  });

  it("rejects a mismatched order, payment, or amount", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const store = memory();
    await post(
      store,
      body({ event: "order.paid", linkedOrderId: "order_other" }),
      "evt-order-mismatch",
    );
    await post(
      store,
      body({ event: "payment.captured", paymentSubscriptionId: "sub_other" }),
      "evt-payment-mismatch",
    );
    await post(store, body({ event: "payment.captured", amount: 100 }), "evt-amount-mismatch");
    await post(store, body({ event: "payment.captured", currency: "USD" }), "evt-currency-mismatch");
    await post(store, body({ event: "payment.captured", notedBusinessId: "biz-other" }), "evt-business-mismatch");
    assert.equal(store.row.status, SubscriptionStatus.PENDING);
    assert.equal(store.writes(), 0);
  });

  it("keeps an earlier authorized event behind a later capture, and ignores an older period", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const store = memory();
    await post(
      store,
      body({ event: "payment.authorized", paymentStatus: "authorized", subscriptionStatus: "authenticated" }),
      "evt-order-1",
    );
    assert.equal(store.row.status, SubscriptionStatus.PENDING);
    const captured = await post(
      store,
      body({ event: "payment.captured", subscriptionStatus: "authenticated", currentEnd: 1_761_955_200 }),
      "evt-order-2",
    );
    assert.equal(captured.status, 200);
    assert.equal(store.row.status, SubscriptionStatus.ACTIVE);
    const end = store.row.currentPeriodEnd?.toISOString();
    await post(
      store,
      body({ event: "subscription.charged", currentEnd: 1_760_000_000 }),
      "evt-order-3",
    );
    assert.equal(store.row.status, SubscriptionStatus.ACTIVE);
    assert.equal(store.row.currentPeriodEnd?.toISOString(), end);
    const renewalEnd = 1_764_547_200;
    const renewed = await post(
      store,
      body({
        event: "subscription.charged",
        currentStart: 1_761_955_200,
        currentEnd: renewalEnd,
      }),
      "evt-order-4",
    );
    assert.equal(renewed.status, 200);
    assert.equal(store.row.currentPeriodStart?.toISOString(), "2025-11-01T00:00:00.000Z");
    assert.equal(store.row.currentPeriodEnd?.toISOString(), "2025-12-01T00:00:00.000Z");
  });

  it("releases a refund event claim when reconciliation fails so the retry can persist it", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.RAZORPAY_STARTER_PLAN_ID = planId;
    const store = memory(SubscriptionStatus.ACTIVE);
    store.row.currentPeriodStart = new Date("2025-10-01T00:00:00.000Z");
    store.row.currentPeriodEnd = new Date("2025-11-01T00:00:00.000Z");
    const raw = body({ event: "payment.refunded", paymentStatus: "refunded" });
    let attempts = 0;
    const failed = await handleRazorpayWebhook(requestFor(raw, "evt-refund-retry"), store.db, {
      reconcileRefund: async () => {
        attempts += 1;
        throw new Error("database unavailable");
      },
    });
    assert.equal(failed.status, 500);
    assert.equal(store.row.status, SubscriptionStatus.ACTIVE);
    const retried = await handleRazorpayWebhook(requestFor(raw, "evt-refund-retry"), store.db, {
      reconcileRefund: async (paymentId) => {
        attempts += 1;
        assert.equal(paymentId, "pay_unit");
      },
    });
    assert.equal(retried.status, 200);
    assert.equal(attempts, 2);
    assert.equal(store.row.status, SubscriptionStatus.CANCELLED);
  });

  it("does not treat the checkout window as activation", () => {
    assert.equal(
      activationMessage({
        razorpay_payment_id: "pay_unit",
        razorpay_subscription_id: subscriptionId,
        razorpay_signature: "ab".repeat(32),
      } as never),
      null,
    );
    assert.equal(activationMessage({ ok: true, data: { status: "PENDING" } }), null);
    assert.equal(activationMessage({ ok: true, data: { status: "ACTIVE" } }), "Payment received. Your plan is now active.");
  });
});
