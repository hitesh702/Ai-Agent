/**
 * Plan prices, entitlements and reservation rules. No database and no Razorpay API.
 * Run: npx tsx --test lib/billing/entitlements.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SubscriptionStatus } from "@prisma/client";
import { assessRazorpayConfirmation } from "./razorpay/verification";
import {
  featureLabel,
  getPlan,
  planAmountPaise,
  planHasFeature,
} from "./plans";
import { reservationFits, subscriptionIsEntitled } from "./usage";

const captured = {
  event: "payment.captured",
  paymentId: "pay_123",
  paymentStatus: "captured",
  orderId: "order_123",
  linkedOrderId: null,
  orderStatus: null,
  orderAmountPaise: null,
  currency: "INR",
  orderCurrency: null,
  subscriptionStatus: "active",
  remotePlanId: "plan_expected",
  expectedPlanId: "plan_expected",
  paymentSubscriptionId: "sub_123",
  expectedSubscriptionId: "sub_123",
  notedBusinessId: "biz_a",
  localBusinessId: "biz_a",
};

describe("subscription pricing", () => {
  it("prices Starter and Growth in rupees and paise", () => {
    assert.equal(getPlan("STARTER").monthlyPrice, 599);
    assert.equal(planAmountPaise("STARTER"), 59900);
    assert.equal(getPlan("STARTER").includedMinutes, 50);
    assert.equal(getPlan("STARTER").includedLeads, 100);
    assert.equal(getPlan("STARTER").includedAgents, 1);

    assert.equal(getPlan("GROWTH").monthlyPrice, 1999);
    assert.equal(planAmountPaise("GROWTH"), 199900);
    assert.equal(getPlan("GROWTH").includedMinutes, 200);
    assert.equal(getPlan("GROWTH").includedLeads, 500);
    assert.equal(getPlan("GROWTH").includedAgents, 3);

    assert.equal(getPlan("BUSINESS").monthlyPrice, null);
    assert.equal(planAmountPaise("BUSINESS"), null);
  });

  it("rejects a payment whose paise amount is not the plan price", () => {
    const accepted = assessRazorpayConfirmation({
      ...captured,
      amountPaise: 59900,
      expectedAmountPaise: planAmountPaise("STARTER"),
    });
    const mismatch = assessRazorpayConfirmation({
      ...captured,
      amountPaise: 199900,
      expectedAmountPaise: planAmountPaise("STARTER"),
    });
    assert.equal(accepted.ok, true);
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.reason, "amount");
  });
});

describe("feature entitlements", () => {
  it("keeps Growth features off Starter and on Growth", () => {
    for (const feature of ["csv_import", "campaigns", "followups", "appointments", "advanced_analytics"] as const) {
      assert.equal(planHasFeature("STARTER", feature), false);
      assert.equal(planHasFeature("GROWTH", feature), true);
      assert.equal(planHasFeature(null, feature), false);
    }
    assert.equal(planHasFeature("STARTER", "transcripts"), true);
    assert.equal(planHasFeature("STARTER", "summaries"), true);
    assert.equal(planHasFeature("STARTER", "knowledge"), true);
    assert.equal(planHasFeature("STARTER", "basic_analytics"), true);
    assert.match(featureLabel("campaigns"), /campaigns/i);
  });

  it("does not treat another business plan as this business plan", () => {
    const starterBusiness = "STARTER" as const;
    const growthBusiness = "GROWTH" as const;
    assert.equal(planHasFeature(starterBusiness, "campaigns"), false);
    assert.equal(planHasFeature(growthBusiness, "campaigns"), true);
  });

  it("ends entitlements when the stored period has expired", () => {
    const now = new Date("2026-12-14T12:00:00.000Z");
    assert.equal(subscriptionIsEntitled({
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: new Date("2026-12-01T00:00:00.000Z"),
    }, now), false);
    assert.equal(subscriptionIsEntitled({
      status: SubscriptionStatus.CANCELLED,
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
    }, now), false);
    assert.equal(subscriptionIsEntitled({
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
    }, now), true);
    const previous = process.env.RAZORPAY_ENV;
    process.env.RAZORPAY_ENV = "test";
    assert.equal(subscriptionIsEntitled({
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
      paymentEnvironment: "live",
    }, now), false);
    process.env.RAZORPAY_ENV = "live";
    assert.equal(subscriptionIsEntitled({
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
      paymentEnvironment: "test",
    }, now), false);
    assert.equal(subscriptionIsEntitled({
      status: SubscriptionStatus.TRIALING,
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
      paymentEnvironment: "test",
    }, now), true);
    if (previous === undefined) delete process.env.RAZORPAY_ENV;
    else process.env.RAZORPAY_ENV = previous;
  });
});

describe("usage reservations", () => {
  it("lets only the first concurrent request take the last unit", () => {
    assert.equal(reservationFits(49, 0, 1, 50), true);
    assert.equal(reservationFits(49, 1, 1, 50), false);
    assert.equal(reservationFits(0, 0, 1, 1), true);
    assert.equal(reservationFits(1, 0, 1, 1), false);
    assert.equal(reservationFits(99, 0, 2, 100), false);
  });
});
