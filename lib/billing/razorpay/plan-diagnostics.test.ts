/**
 * Read-only Razorpay plan check. No database and no Razorpay API.
 * Run: npx tsx --test lib/billing/razorpay/plan-diagnostics.test.ts
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ApiError } from "@/lib/api/http";
import {
  credentialsConfigured,
  diagnoseConfiguredPlans,
  razorpayModeFromKeyId,
  runPlanCheckSafely,
  type FetchedPlan,
} from "./plan-diagnostics";
import { checkoutPlanId, isCheckoutPlanIdFormat } from "./plan-id";

const ORIGINAL = {
  starter: process.env.RAZORPAY_STARTER_PLAN_ID,
  growth: process.env.RAZORPAY_GROWTH_PLAN_ID,
};

afterEach(() => {
  restore("RAZORPAY_STARTER_PLAN_ID", ORIGINAL.starter);
  restore("RAZORPAY_GROWTH_PLAN_ID", ORIGINAL.growth);
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function monthlyPlan(amount: number): FetchedPlan {
  return { amount, currency: "INR", period: "monthly", interval: 1 };
}

describe("checkout plan id", () => {
  it("uses the trimmed environment value checkout sends to Razorpay", () => {
    process.env.RAZORPAY_STARTER_PLAN_ID = "  plan_starter123  ";
    assert.equal(checkoutPlanId("STARTER"), "plan_starter123");
    assert.equal(isCheckoutPlanIdFormat("plan_starter123"), true);
    assert.equal(isCheckoutPlanIdFormat("\"plan_starter123\""), false);
    assert.equal(isCheckoutPlanIdFormat("item_starter123"), false);
  });

  it("refuses an empty plan id", () => {
    process.env.RAZORPAY_GROWTH_PLAN_ID = "   ";
    assert.throws(() => checkoutPlanId("GROWTH"), (error: unknown) => {
      return error instanceof ApiError && error.status === 500;
    });
  });
});

describe("razorpay plan diagnostics", () => {
  it("classifies mode without keeping the key id", () => {
    assert.equal(razorpayModeFromKeyId("rzp_test_example"), "test");
    assert.equal(razorpayModeFromKeyId("rzp_live_example"), "live");
    assert.equal(razorpayModeFromKeyId(""), "missing");
    assert.equal(razorpayModeFromKeyId("not-a-key"), "unknown");
    assert.equal(credentialsConfigured("rzp_test_example", "secret-value"), true);
    assert.equal(credentialsConfigured("rzp_test_example", "  "), false);
  });

  it("accepts a monthly plan whose paise amount matches checkout", async () => {
    const seen: string[] = [];
    const results = await diagnoseConfiguredPlans({
      mode: "test",
      credentialsConfigured: true,
      planIdFor: (plan) => (plan === "STARTER" ? "plan_starter123" : "plan_growth123"),
      expectedAmountPaise: (plan) => (plan === "STARTER" ? 299900 : 699900),
      fetchPlan: async (planId) => {
        seen.push(planId);
        return monthlyPlan(planId === "plan_starter123" ? 299900 : 699900);
      },
    });
    assert.deepEqual(seen, ["plan_starter123", "plan_growth123"]);
    assert.equal(results[0]?.planExists, true);
    assert.equal(results[0]?.expectedAmount, 299900);
    assert.equal(results[0]?.actualAmount, 299900);
    assert.equal(results[0]?.monthly, true);
    assert.equal(results[0]?.httpStatus, 200);
    assert.equal(results[0]?.description, null);
    assert.equal(results[1]?.actualAmount, 699900);
    assert.equal(JSON.stringify(results).includes("rzp_"), false);
  });

  it("records a provider 400 without fetching when live mode is refused", async () => {
    let calls = 0;
    const results = await diagnoseConfiguredPlans({
      mode: "live",
      credentialsConfigured: true,
      planIdFor: () => "plan_starter123",
      expectedAmountPaise: () => 299900,
      fetchPlan: async () => {
        calls += 1;
        return monthlyPlan(299900);
      },
    });
    assert.equal(calls, 0);
    assert.equal(results.length, 2);
    assert.equal(results[0]?.planExists, false);
    assert.match(results[0]?.description ?? "", /Live mode is refused/);
  });

  it("keeps a not-found plan response and still checks the other plan", async () => {
    const results = await diagnoseConfiguredPlans({
      mode: "test",
      credentialsConfigured: true,
      planIdFor: (plan) => (plan === "STARTER" ? "plan_missing" : "plan_growth123"),
      expectedAmountPaise: () => 299900,
      fetchPlan: async (planId) => {
        if (planId === "plan_missing") {
          throw {
            statusCode: 400,
            error: {
              description: "The ID provided is invalid or could not be found for rzp_test_secretvalue",
            },
          };
        }
        return monthlyPlan(699900);
      },
    });
    assert.equal(results[0]?.planExists, false);
    assert.equal(results[0]?.httpStatus, 400);
    assert.match(results[0]?.description ?? "", /could not be found/);
    assert.equal(results[0]?.description?.includes("rzp_test_"), false);
    assert.equal(results[1]?.planExists, true);
    assert.equal(results[1]?.monthly, true);
    assert.equal(results[1]?.actualAmount, 699900);
    assert.match(results[1]?.description ?? "", /does not match/);
  });

  it("does not throw when the plan fetch fails or times out", async () => {
    const lines: string[] = [];
    const original = console.error;
    console.error = (line?: unknown) => {
      lines.push(String(line));
    };
    try {
      await runPlanCheckSafely({
        mode: "test",
        credentialsConfigured: true,
        planIdFor: () => {
          throw new Error("boom rzp_test_secretvalue");
        },
        expectedAmountPaise: () => 299900,
        fetchPlan: async () => monthlyPlan(299900),
        timeoutMs: 1000,
      });
      await runPlanCheckSafely({
        mode: "test",
        credentialsConfigured: true,
        planIdFor: () => "plan_starter123",
        expectedAmountPaise: () => 299900,
        fetchPlan: () => new Promise(() => {}),
        timeoutMs: 20,
      });
    } finally {
      console.error = original;
    }
    const serialized = lines.join("\n");
    assert.equal(serialized.includes("rzp_test_"), false);
    assert.match(serialized, /timed out/);
    assert.equal(serialized.includes("secretvalue"), false);
  });
});
