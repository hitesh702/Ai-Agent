import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BILLING_PLANS } from "@/lib/billing/plans";
import {
  paymentEnvironment,
  planIdBelongsToOtherEnvironment,
  planIdFor,
  storedPaymentEnvironment,
  validateRazorpayKeys,
} from "./environment";

const live = {
  RAZORPAY_ENV: "live",
  RAZORPAY_KEY_ID: "rzp_live_example",
  RAZORPAY_LIVE_STARTER_PLAN_ID: "plan_LiveStarter",
  RAZORPAY_LIVE_GROWTH_PLAN_ID: "plan_LiveGrowth",
  RAZORPAY_STARTER_PLAN_ID: "plan_TestStarter",
  RAZORPAY_GROWTH_PLAN_ID: "plan_TestGrowth",
};

describe("Razorpay environment", () => {
  it("keeps the published prices", () => {
    assert.equal(BILLING_PLANS.STARTER.monthlyPrice, 599);
    assert.equal(BILLING_PLANS.GROWTH.monthlyPrice, 1999);
    assert.equal(BILLING_PLANS.BUSINESS.monthlyPrice, null);
  });

  it("defaults to test mode and rejects an unknown value", () => {
    assert.equal(paymentEnvironment({}), "test");
    assert.equal(paymentEnvironment({ RAZORPAY_ENV: "test" }), "test");
    assert.throws(() => paymentEnvironment({ RAZORPAY_ENV: "production" }), /RAZORPAY_ENV must be test or live/);
  });

  it("treats a missing subscription environment as test", () => {
    assert.equal(storedPaymentEnvironment(null), "test");
    assert.equal(storedPaymentEnvironment("live"), "live");
    assert.equal(storedPaymentEnvironment("TEST"), "test");
  });

  it("refuses a live key unless Live Mode is explicit", () => {
    assert.throws(
      () => validateRazorpayKeys({ RAZORPAY_KEY_ID: "rzp_live_example" }),
      /Test Mode key when Razorpay Live Mode is off/,
    );
    assert.throws(
      () => validateRazorpayKeys({ RAZORPAY_ENV: "live", RAZORPAY_KEY_ID: "rzp_test_example" }),
      /Live Mode key/,
    );
    assert.doesNotThrow(() => validateRazorpayKeys(live));
  });

  it("keeps test and live plan ids separate", () => {
    assert.equal(planIdFor("STARTER", live), "plan_LiveStarter");
    assert.equal(planIdFor("STARTER", { RAZORPAY_STARTER_PLAN_ID: "plan_TestStarter" }), "plan_TestStarter");
    assert.equal(planIdBelongsToOtherEnvironment("plan_TestStarter", live), true);
    assert.equal(planIdBelongsToOtherEnvironment("plan_LiveStarter", live), false);
    assert.throws(
      () =>
        validateRazorpayKeys({
          ...live,
          RAZORPAY_LIVE_STARTER_PLAN_ID: "plan_TestStarter",
        }),
      /different from Test Mode plan ids/,
    );
  });
});
