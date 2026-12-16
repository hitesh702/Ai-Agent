/**
 * Razorpay Test Mode is the default. Live Mode runs only when RAZORPAY_ENV=live
 * and the key id, plan ids, and webhook secret all belong to that live account.
 * A live key is never accepted while Live Mode is off.
 */

export type PaymentEnvironment = "test" | "live";

type Env = Record<string, string | undefined>;

const PLAN_ID_PATTERN = /^plan_[A-Za-z0-9]+$/;

export function paymentEnvironment(env: Env = process.env): PaymentEnvironment {
  const raw = env.RAZORPAY_ENV?.trim().toLowerCase() ?? "";
  if (!raw || raw === "test") return "test";
  if (raw === "live") return "live";
  throw new Error("RAZORPAY_ENV must be test or live");
}

export function storedPaymentEnvironment(value: string | null | undefined): PaymentEnvironment {
  return value === "live" ? "live" : "test";
}

function planVariable(mode: PaymentEnvironment, plan: "STARTER" | "GROWTH") {
  if (mode === "live") {
    return plan === "STARTER" ? "RAZORPAY_LIVE_STARTER_PLAN_ID" : "RAZORPAY_LIVE_GROWTH_PLAN_ID";
  }
  return plan === "STARTER" ? "RAZORPAY_STARTER_PLAN_ID" : "RAZORPAY_GROWTH_PLAN_ID";
}

export function planIdFor(plan: "STARTER" | "GROWTH", env: Env = process.env): string | null {
  const value = env[planVariable(paymentEnvironment(env), plan)]?.trim() ?? "";
  return value || null;
}

export function planIdBelongsToOtherEnvironment(planId: string | null | undefined, env: Env = process.env): boolean {
  const value = planId?.trim() ?? "";
  if (!value) return false;
  const other: PaymentEnvironment = paymentEnvironment(env) === "live" ? "test" : "live";
  const starter = env[planVariable(other, "STARTER")]?.trim();
  const growth = env[planVariable(other, "GROWTH")]?.trim();
  return value === starter || value === growth;
}

/**
 * Checks that the key id and plan ids belong to the selected environment.
 * Does not print the key id or any secret.
 */
export function validateRazorpayKeys(env: Env = process.env): void {
  const mode = paymentEnvironment(env);
  const keyId = env.RAZORPAY_KEY_ID?.trim() ?? "";
  const expectedPrefix = mode === "live" ? "rzp_live_" : "rzp_test_";
  if (mode === "live" && !keyId) {
    throw new Error("RAZORPAY_KEY_ID is required when RAZORPAY_ENV=live");
  }
  if (keyId && !keyId.startsWith(expectedPrefix)) {
    throw new Error(
      mode === "live"
        ? "RAZORPAY_KEY_ID must be a Live Mode key when RAZORPAY_ENV=live"
        : "RAZORPAY_KEY_ID must be a Test Mode key when Razorpay Live Mode is off",
    );
  }
  if (keyId.startsWith("rzp_live_") && mode !== "live") {
    throw new Error("RAZORPAY_KEY_ID must be a Test Mode key when Razorpay Live Mode is off");
  }

  if (mode !== "live") return;
  const starter = planIdFor("STARTER", env);
  const growth = planIdFor("GROWTH", env);
  if (!starter || !growth || !PLAN_ID_PATTERN.test(starter) || !PLAN_ID_PATTERN.test(growth)) {
    throw new Error("RAZORPAY_LIVE_STARTER_PLAN_ID and RAZORPAY_LIVE_GROWTH_PLAN_ID are required when RAZORPAY_ENV=live");
  }
  if (starter === growth) {
    throw new Error("Live Razorpay plan ids must be different from each other");
  }
  const testStarter = env.RAZORPAY_STARTER_PLAN_ID?.trim();
  const testGrowth = env.RAZORPAY_GROWTH_PLAN_ID?.trim();
  if ((testStarter && testStarter === starter) || (testGrowth && testGrowth === growth)) {
    throw new Error("Live Razorpay plan ids must be different from Test Mode plan ids");
  }
}
