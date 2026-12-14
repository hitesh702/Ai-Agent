/**
 * Billing periods are taken from Razorpay dates. No database and no API call.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideBillingPeriod, providerBillingPeriod } from "./billing-period";

const start = 1_759_276_800;
const oneMonthEnd = 1_761_955_200;
const quarterEnd = start + 90 * 24 * 60 * 60;

function pending(currentStart: unknown, currentEnd: unknown) {
  return decideBillingPeriod({
    currentStart,
    currentEnd,
    storedStart: null,
    storedEnd: null,
    status: "PENDING",
  });
}

describe("Razorpay billing period", () => {
  it("uses the provider cycle for checkout and webhooks, including a non-monthly cycle", () => {
    const checkout = pending(start, quarterEnd);
    const webhook = decideBillingPeriod({
      currentStart: start,
      currentEnd: quarterEnd,
      storedStart: null,
      storedEnd: null,
      status: "PENDING",
    });
    assert.deepEqual(checkout, webhook);
    assert.equal(checkout.action, "apply");
    if (checkout.action !== "apply") return;
    assert.equal(checkout.period.start.toISOString(), "2025-10-01T00:00:00.000Z");
    assert.equal(checkout.period.end.toISOString(), new Date(quarterEnd * 1000).toISOString());
    assert.notEqual(
      checkout.period.end.toISOString(),
      new Date(oneMonthEnd * 1000).toISOString(),
    );
  });

  it("keeps activation pending when the provider period is missing or inverted", () => {
    for (const input of [
      pending(start, null),
      pending(null, oneMonthEnd),
      pending(start, start),
      pending(oneMonthEnd, start),
      pending("nope", oneMonthEnd),
    ]) {
      assert.equal(input.action, "pending");
    }
    assert.equal(providerBillingPeriod({ currentStart: start, currentEnd: oneMonthEnd })?.end.toISOString(), "2025-11-01T00:00:00.000Z");
  });

  it("does not let an older or duplicate period shorten, extend, or replace a newer one", () => {
    const storedStart = new Date(start * 1000);
    const storedEnd = new Date(quarterEnd * 1000);
    const older = decideBillingPeriod({
      currentStart: start,
      currentEnd: oneMonthEnd,
      storedStart,
      storedEnd,
      status: "ACTIVE",
    });
    const duplicate = decideBillingPeriod({
      currentStart: start,
      currentEnd: quarterEnd,
      storedStart,
      storedEnd,
      status: "ACTIVE",
    });
    const renewal = decideBillingPeriod({
      currentStart: quarterEnd,
      currentEnd: quarterEnd + 30 * 24 * 60 * 60,
      storedStart,
      storedEnd,
      status: "ACTIVE",
    });
    assert.equal(older.action, "keep");
    assert.equal(duplicate.action, "keep");
    assert.equal(renewal.action, "apply");
    if (renewal.action === "apply") {
      assert.equal(renewal.period.start.toISOString(), storedEnd.toISOString());
      assert.ok(renewal.period.end > storedEnd);
    }
  });

  it("does not create a period for a cancelled subscription", () => {
    const decision = decideBillingPeriod({
      currentStart: start,
      currentEnd: oneMonthEnd,
      storedStart: null,
      storedEnd: null,
      status: "CANCELLED",
    });
    assert.equal(decision.action, "keep");
  });
});
