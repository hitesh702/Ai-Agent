import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SubscriptionStatus } from "@prisma/client";
import {
  cancellationFailureKind,
  cancellationProviderOutcome,
  renewalExtendsCancelledPeriod,
} from "@/lib/billing/cancellation";
import { refundAmountIsValid } from "@/lib/billing/refunds";
import { subscriptionIsEntitled } from "@/lib/billing/usage";

const payment = {
  id: "pay_abc",
  status: "captured",
  amountPaise: 59900,
  amountRefundedPaise: 0,
  currency: "INR",
  subscriptionId: "sub_abc",
};

describe("cancellation decisions", () => {
  const now = new Date("2026-12-18T00:00:00.000Z");
  const later = new Date("2027-01-18T00:00:00.000Z");

  it("keeps access when the provider cancels at a future cycle end", () => {
    assert.equal(cancellationProviderOutcome({ status: "active", currentEnd: later }, now), "scheduled");
    assert.equal(cancellationProviderOutcome({ status: "cancelled", currentEnd: later }, now), "scheduled");
    assert.equal(cancellationProviderOutcome({ status: "cancelled", currentEnd: now }, now), "ended");
    assert.equal(cancellationProviderOutcome({ status: "created", currentEnd: later }, now), "unchanged");
  });

  it("treats a provider timeout as ambiguous and a 400 as rejected", () => {
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    assert.equal(cancellationFailureKind(timeout), "ambiguous");
    assert.equal(cancellationFailureKind({ statusCode: 400 }), "rejected");
  });

  it("blocks a renewal past the accepted cancellation date", () => {
    assert.equal(renewalExtendsCancelledPeriod("accepted", later, new Date("2027-02-18T00:00:00.000Z")), true);
    assert.equal(renewalExtendsCancelledPeriod("accepted", later, later), false);
    assert.equal(renewalExtendsCancelledPeriod("uncertain", later, new Date("2027-02-18T00:00:00.000Z")), false);
  });

  it("keeps paid access until the stored period end and not after", () => {
    const row = {
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: later,
      paymentEnvironment: "test",
    };
    assert.equal(subscriptionIsEntitled(row, now), true);
    assert.equal(subscriptionIsEntitled(row, new Date(later.getTime() + 1)), false);
    assert.equal(subscriptionIsEntitled({ ...row, status: SubscriptionStatus.CANCELLED }, now), false);
  });

  it("rejects a refund above the captured amount or in another currency", () => {
    assert.equal(refundAmountIsValid(59900, payment), true);
    assert.equal(refundAmountIsValid(59901, payment), false);
    assert.equal(refundAmountIsValid(100, { ...payment, currency: "USD" }), false);
    assert.equal(refundAmountIsValid(1, { ...payment, amountRefundedPaise: 59900 }), false);
  });
});
