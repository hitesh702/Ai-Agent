/**
 * Subscription creation payload and Razorpay error mapping.
 * The Razorpay API is not called.
 * Run: npx tsx --test lib/billing/razorpay-subscription.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkoutFailure } from "./razorpay/errors";
import { subscriptionCreateParams } from "./razorpay/subscription-request";

describe("subscription creation", () => {
  it("sends the plan, cycle count, quantity, and notify flag Razorpay requires", () => {
    assert.deepEqual(
      subscriptionCreateParams({
        planId: "plan_test_starter",
        totalCount: 12,
        quantity: 1,
        customerNotify: true,
        notes: { product: "CallAI", plan: "STARTER", businessId: "biz_1" },
      }),
      {
        plan_id: "plan_test_starter",
        total_count: 12,
        quantity: 1,
        customer_notify: 1,
        notes: { product: "CallAI", plan: "STARTER", businessId: "biz_1" },
      },
    );
  });

  it("rejects a missing plan id and a non-positive cycle count before calling Razorpay", () => {
    assert.throws(() => subscriptionCreateParams({ planId: "  ", totalCount: 12 }), /Plan ID is required/);
    assert.throws(() => subscriptionCreateParams({ planId: "plan_test", totalCount: 0 }), /total count/);
  });

  it("maps a plan-not-found response to a safe checkout error", () => {
    const providerError = {
      statusCode: 400,
      error: {
        code: "BAD_REQUEST_ERROR",
        description: "The ID provided is invalid or could not be found.",
        reason: "input_validation_failed",
        field: "plan_id",
        source: "business",
        step: "payment_initiation",
        metadata: { key_secret: "must-not-leak" },
      },
    };

    const failure = checkoutFailure(providerError, "[object Object]");
    assert.equal(failure.log.statusCode, 400);
    assert.equal(failure.log.code, "BAD_REQUEST_ERROR");
    assert.equal(failure.log.description, "The ID provided is invalid or could not be found.");
    assert.equal(failure.log.reason, "input_validation_failed");
    assert.equal(failure.log.field, "plan_id");
    assert.equal(failure.log.source, "business");
    assert.equal(failure.log.step, "payment_initiation");
    assert.equal(failure.response?.status, 400);
    assert.match(failure.response?.message ?? "", /could not find this plan/i);
    const serialized = JSON.stringify(failure);
    assert.equal(serialized.includes("[object Object]"), false);
    assert.equal(serialized.includes("must-not-leak"), false);
    assert.equal(serialized.includes("key_secret"), false);
  });

  it("hides credentials when Razorpay rejects the key", () => {
    const failure = checkoutFailure(
      {
        statusCode: 401,
        error: {
          code: "BAD_REQUEST_ERROR",
          description: "Authentication failed for rzp_test_secretvalue",
        },
      },
      "unused",
    );

    assert.equal(failure.response?.status, 502);
    assert.match(failure.response?.message ?? "", /API credentials/);
    assert.equal(String(failure.log.description).includes("rzp_test_"), false);
    assert.equal(JSON.stringify(failure).includes("secretvalue"), false);
  });
});
