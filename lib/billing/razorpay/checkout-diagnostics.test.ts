/**
 * Checkout failure classification. No database and no Razorpay API.
 * Run: npx tsx --test lib/billing/razorpay/checkout-diagnostics.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decideAttemptRecovery,
  diagnoseCheckoutError,
  diagnosePersistenceError,
  recoveryDiagnosis,
  sanitizeCheckoutText,
} from "./checkout-diagnostics";

describe("checkout diagnostics", () => {
  it("distinguishes authentication, plan, payload, network, and provider failures", () => {
    const auth = diagnoseCheckoutError({
      statusCode: 401,
      error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed for rzp_test_secretvalue" },
    });
    assert.equal(auth.kind, "authentication");
    assert.equal(auth.uncertain, false);
    assert.equal(auth.description?.includes("rzp_test_"), false);

    const plan = diagnoseCheckoutError({
      statusCode: 400,
      error: {
        code: "BAD_REQUEST_ERROR",
        description: "The ID provided is invalid or could not be found.",
        field: "plan_id",
      },
    });
    assert.equal(plan.kind, "invalid_plan");
    assert.equal(plan.uncertain, false);

    const payload = diagnoseCheckoutError({
      statusCode: 400,
      error: { code: "BAD_REQUEST_ERROR", description: "total_count is required" },
    });
    assert.equal(payload.kind, "invalid_payload");
    assert.equal(payload.uncertain, false);

    const down = diagnoseCheckoutError({
      statusCode: 500,
      error: { code: "SERVER_ERROR", description: "something went wrong" },
    });
    assert.equal(down.kind, "provider_unavailable");
    assert.equal(down.uncertain, true);

    const network = diagnoseCheckoutError(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
    assert.equal(network.kind, "network");
    assert.equal(network.statusCode, null);
    assert.equal(network.uncertain, true);
  });

  it("does not treat a missing plan configuration as an uncertain provider failure", () => {
    const error = new Error("Razorpay STARTER plan is not configured");
    error.name = "ApiError";
    const diagnosis = diagnoseCheckoutError(error);
    assert.equal(diagnosis.kind, "invalid_plan");
    assert.equal(diagnosis.uncertain, false);
  });

  it("keeps persistence failures separate and drops the database message", () => {
    const error = new Error("mongodb+srv://user:secret@cluster.example.net/smartcall_production insert failed");
    error.name = "MongoServerError";
    Object.assign(error, { code: 11000 });
    const diagnosis = diagnosePersistenceError(error);
    assert.equal(diagnosis.kind, "persistence");
    assert.equal(diagnosis.code, "11000");
    assert.equal(diagnosis.uncertain, false);
    assert.equal(diagnosis.description, "MongoServerError");
    assert.equal(JSON.stringify(diagnosis).includes("secret"), false);
  });

  it("creates a replacement checkout only when the attempt is confirmed absent", () => {
    assert.equal(
      decideAttemptRecovery({ status: "found", subscriptionId: "sub_1", customerId: null }),
      "reuse",
    );
    assert.equal(decideAttemptRecovery({ status: "absent" }), "create");
    assert.equal(decideAttemptRecovery({ status: "inconclusive" }), "wait");
    assert.equal(recoveryDiagnosis({ status: "inconclusive" }).uncertain, true);
    assert.equal(recoveryDiagnosis({ status: "absent" }).uncertain, false);
  });

  it("strips credentials from diagnostic text", () => {
    const cleaned = sanitizeCheckoutText(
      "Authentication failed for rzp_test_secretvalue Bearer abc key_secret=hidden mongodb+srv://a:b@host/db",
    );
    assert.equal(cleaned.includes("secretvalue"), false);
    assert.equal(cleaned.includes("Bearer abc"), false);
    assert.equal(cleaned.includes("hidden"), false);
    assert.equal(cleaned.includes("mongodb+srv"), false);
  });
});
