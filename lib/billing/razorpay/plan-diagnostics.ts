/**
 * Read-only comparison of the plan ids checkout will send against fetched
 * Razorpay plans. Nothing here creates a plan, subscription, or payment.
 */
import { razorpayErrorDetails } from "@/lib/billing/razorpay/errors";
import { isCheckoutPlanIdFormat } from "@/lib/billing/razorpay/plan-id";
import { securityLog } from "@/lib/security/log";

export type RazorpayMode = "test" | "live" | "missing" | "unknown";

export type FetchedPlan = {
  amount: number | null;
  currency: string | null;
  period: string | null;
  interval: number | null;
};

export type PlanCheckResult = {
  mode: RazorpayMode;
  credentialsConfigured: boolean;
  plan: "STARTER" | "GROWTH";
  planIdFormatValid: boolean;
  planExists: boolean;
  expectedAmount: number | null;
  actualAmount: number | null;
  currency: string | null;
  period: string | null;
  interval: number | null;
  monthly: boolean;
  httpStatus: number | null;
  description: string | null;
};

const CHECKOUT_PLANS = ["STARTER", "GROWTH"] as const;

export function razorpayModeFromKeyId(keyId: string | undefined): RazorpayMode {
  const value = keyId?.trim() ?? "";
  if (!value) return "missing";
  if (value.startsWith("rzp_test_")) return "test";
  if (value.startsWith("rzp_live_")) return "live";
  return "unknown";
}

export function credentialsConfigured(keyId: string | undefined, keySecret: string | undefined): boolean {
  return Boolean(keyId?.trim() && keySecret?.trim());
}

function sanitizeDescription(value: string | null): string | null {
  if (!value) return null;
  const cleaned = value
    .replace(/rzp_(?:test|live)_[A-Za-z0-9]+/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "mongodb://[redacted]")
    .replace(/\b(?:key_secret|api[_-]?key|secret|password|authorization)\b\s*[:=]\s*\S+/gi, "[redacted]")
    .replace(/\bplan_[A-Za-z0-9]+\b/g, "[plan]")
    .trim()
    .slice(0, 300);
  return cleaned || null;
}

function providerFailure(error: unknown): { httpStatus: number | null; description: string | null } {
  const details = razorpayErrorDetails(error);
  if (details) {
    return {
      httpStatus: details.statusCode,
      description: sanitizeDescription(details.description),
    };
  }
  const message = error instanceof Error ? sanitizeDescription(error.message) : null;
  return { httpStatus: null, description: message };
}

function emptyResult(
  mode: RazorpayMode,
  configured: boolean,
  plan: "STARTER" | "GROWTH",
  expectedAmount: number | null,
  description: string | null,
): PlanCheckResult {
  return {
    mode,
    credentialsConfigured: configured,
    plan,
    planIdFormatValid: false,
    planExists: false,
    expectedAmount,
    actualAmount: null,
    currency: null,
    period: null,
    interval: null,
    monthly: false,
    httpStatus: null,
    description,
  };
}

export async function diagnoseConfiguredPlans(input: {
  mode: RazorpayMode;
  credentialsConfigured: boolean;
  planIdFor: (plan: "STARTER" | "GROWTH") => string;
  expectedAmountPaise: (plan: "STARTER" | "GROWTH") => number | null;
  fetchPlan?: (planId: string) => Promise<FetchedPlan>;
}): Promise<PlanCheckResult[]> {
  const results: PlanCheckResult[] = [];
  for (const plan of CHECKOUT_PLANS) {
    const expectedAmount = input.expectedAmountPaise(plan);
    if (!input.credentialsConfigured || input.mode !== "test" || !input.fetchPlan) {
      const description = !input.credentialsConfigured
        ? "Razorpay credentials are not configured."
        : input.mode === "live"
          ? "Live mode is refused. The plan was not fetched."
          : "Plan fetch was not run.";
      results.push(emptyResult(input.mode, input.credentialsConfigured, plan, expectedAmount, description));
      continue;
    }

    let planId = "";
    try {
      planId = input.planIdFor(plan);
    } catch (error) {
      const failure = providerFailure(error);
      results.push(emptyResult(
        input.mode,
        true,
        plan,
        expectedAmount,
        failure.description ?? "Plan id is not configured.",
      ));
      continue;
    }

    const planIdFormatValid = isCheckoutPlanIdFormat(planId);
    try {
      const fetched = await input.fetchPlan(planId);
      const currency = fetched.currency;
      const period = fetched.period;
      const interval = fetched.interval;
      const monthly = period === "monthly" && interval === 1;
      const amountMatches = fetched.amount === expectedAmount;
      const currencyMatches = currency === "INR";
      const aligned = amountMatches && currencyMatches && monthly;
      results.push({
        mode: input.mode,
        credentialsConfigured: true,
        plan,
        planIdFormatValid,
        planExists: true,
        expectedAmount,
        actualAmount: fetched.amount,
        currency,
        period,
        interval,
        monthly,
        httpStatus: 200,
        description: aligned ? null : "Fetched plan does not match the checkout amount, currency, or monthly period.",
      });
    } catch (error) {
      const failure = providerFailure(error);
      results.push({
        mode: input.mode,
        credentialsConfigured: true,
        plan,
        planIdFormatValid,
        planExists: false,
        expectedAmount,
        actualAmount: null,
        currency: null,
        period: null,
        interval: null,
        monthly: false,
        httpStatus: failure.httpStatus,
        description: failure.description ?? "Razorpay could not fetch this plan.",
      });
    }
  }
  return results;
}

export async function runPlanCheckSafely(input: {
  mode: RazorpayMode;
  credentialsConfigured: boolean;
  planIdFor: (plan: "STARTER" | "GROWTH") => string;
  expectedAmountPaise: (plan: "STARTER" | "GROWTH") => number | null;
  fetchPlan?: (planId: string) => Promise<FetchedPlan>;
  timeoutMs: number;
}): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const results = await Promise.race([
      diagnoseConfiguredPlans(input),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Razorpay plan check timed out")), input.timeoutMs);
      }),
    ]);
    logPlanDiagnostics(results);
  } catch (error) {
    const description = error instanceof Error ? error.message : "Razorpay plan check failed";
    securityLog("error", "billing.plan_check", {
      action: "razorpay_plan_check",
      mode: input.mode,
      credentialsConfigured: input.credentialsConfigured,
      plan: null,
      planIdFormatValid: false,
      planExists: false,
      expectedAmount: null,
      actualAmount: null,
      httpStatus: null,
      description: sanitizeDescription(description) ?? "Razorpay plan check failed",
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function logPlanDiagnostics(results: PlanCheckResult[]): void {
  for (const result of results) {
    securityLog(result.planExists && result.description === null ? "info" : "error", "billing.plan_check", {
      action: "razorpay_plan_check",
      mode: result.mode,
      credentialsConfigured: result.credentialsConfigured,
      plan: result.plan,
      planIdFormatValid: result.planIdFormatValid,
      planExists: result.planExists,
      expectedAmount: result.expectedAmount,
      actualAmount: result.actualAmount,
      currency: result.currency,
      period: result.period,
      interval: result.interval,
      monthly: result.monthly,
      httpStatus: result.httpStatus,
      description: result.description,
    });
  }
}
