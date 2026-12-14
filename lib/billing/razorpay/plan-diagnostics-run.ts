/**
 * One read-only plan fetch at production startup. Failures are logged and swallowed.
 */
import "server-only";

import { getPlan } from "@/lib/billing/plans";
import { getRazorpayClient } from "@/lib/billing/razorpay/client";
import {
  credentialsConfigured,
  razorpayModeFromKeyId,
  runPlanCheckSafely,
  type FetchedPlan,
} from "@/lib/billing/razorpay/plan-diagnostics";
import { checkoutPlanId } from "@/lib/billing/razorpay/plan-id";

const DIAGNOSTIC_TIMEOUT_MS = 8_000;

let started = false;

function expectedAmountPaise(plan: "STARTER" | "GROWTH"): number | null {
  const price = getPlan(plan).monthlyPrice;
  return price == null ? null : price * 100;
}

async function fetchPlan(planId: string): Promise<FetchedPlan> {
  const plan = await getRazorpayClient().plans.fetch(planId);
  const amount = Number(plan.item?.amount);
  return {
    amount: Number.isFinite(amount) ? amount : null,
    currency: typeof plan.item?.currency === "string" ? plan.item.currency : null,
    period: typeof plan.period === "string" ? plan.period : null,
    interval: typeof plan.interval === "number" ? plan.interval : null,
  };
}

export async function runStartupRazorpayPlanDiagnostics(): Promise<void> {
  if (started) return;
  if (process.env.RAZORPAY_DIAGNOSTICS !== "true") return;
  started = true;

  const keyId = process.env.RAZORPAY_KEY_ID;
  const mode = razorpayModeFromKeyId(keyId);
  const configured = credentialsConfigured(keyId, process.env.RAZORPAY_KEY_SECRET);
  const allowFetch = configured && mode === "test";

  await runPlanCheckSafely({
    mode,
    credentialsConfigured: configured,
    planIdFor: checkoutPlanId,
    expectedAmountPaise,
    fetchPlan: allowFetch ? fetchPlan : undefined,
    timeoutMs: DIAGNOSTIC_TIMEOUT_MS,
  });
}
