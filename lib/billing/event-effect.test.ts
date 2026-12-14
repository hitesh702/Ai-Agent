import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { billingEventEffect } from "./razorpay/event-effect";

describe("Razorpay event effects", () => {
  it("does not activate a failed or pending payment", () => {
    assert.equal(billingEventEffect("payment.failed"), "payment_failed");
    assert.equal(billingEventEffect("subscription.pending"), "payment_failed");
    assert.notEqual(billingEventEffect("payment.failed"), "activate");
  });

  it("cancels access on a refund and keeps activation on captured events", () => {
    assert.equal(billingEventEffect("payment.refunded"), "refund");
    assert.equal(billingEventEffect("refund.processed"), "refund");
    assert.equal(billingEventEffect("payment.captured"), "activate");
    assert.equal(billingEventEffect("order.paid"), "activate");
    assert.equal(billingEventEffect("subscription.charged"), "activate");
    assert.equal(billingEventEffect("payment.authorized"), "ignore");
    assert.equal(billingEventEffect("subscription.authenticated"), "ignore");
    assert.equal(billingEventEffect("subscription.halted"), "past_due");
    assert.notEqual(billingEventEffect("payment.authorized"), "activate");
  });
});
