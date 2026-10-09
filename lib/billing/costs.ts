/**
 * INTERNAL cost calculation (what one call costs CallAI, not what the customer pays).
 * Server-side only: never send provider rates or this breakdown to the browser.
 *
 * All amounts are in the same currency (INR). The per-call provider amounts
 * (speech, LLM, TTS, storage, infrastructure) come from real provider bills.
 */
import type { BillingPlan } from "./plans";

export type CallCostInput = {
  durationMinutes: number;
  telephonyRatePerMinute: number;
  speechProcessingCost: number;
  llmCost: number;
  ttsCost: number;
  storageCost: number;
  infrastructureCost: number;
};

export type CallCostBreakdown = {
  telephonyCost: number;
  speechProcessingCost: number;
  llmCost: number;
  ttsCost: number;
  storageCost: number;
  infrastructureCost: number;
  totalCost: number;
};

/** Rounds to 4 decimal places so 0.1 + 0.2 shows as 0.3 (provider rates are often fractions of a rupee). */
function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function assertAmount(name: string, value: number) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a number that is 0 or more`);
  }
}

export function calculateCallCost(input: CallCostInput): CallCostBreakdown {
  for (const [name, value] of Object.entries(input)) {
    assertAmount(name, value);
  }

  const telephonyCost = round(input.durationMinutes * input.telephonyRatePerMinute);
  const speechProcessingCost = round(input.speechProcessingCost);
  const llmCost = round(input.llmCost);
  const ttsCost = round(input.ttsCost);
  const storageCost = round(input.storageCost);
  const infrastructureCost = round(input.infrastructureCost);

  const totalCost = round(
    telephonyCost + speechProcessingCost + llmCost + ttsCost + storageCost + infrastructureCost,
  );

  return {
    telephonyCost,
    speechProcessingCost,
    llmCost,
    ttsCost,
    storageCost,
    infrastructureCost,
    totalCost,
  };
}

/**
 * What is left of a plan's monthly price after paying for all its included minutes.
 * Negative = the plan loses money at that cost per minute. `null` = custom plan.
 */
export function estimatePlanMargin(
  plan: Pick<BillingPlan, "monthlyPrice" | "includedMinutes">,
  costPerMinute: number,
): number | null {
  assertAmount("costPerMinute", costPerMinute);
  if (plan.monthlyPrice === null || plan.includedMinutes === null) return null;
  return round(plan.monthlyPrice - plan.includedMinutes * costPerMinute);
}

/** Adds up many call breakdowns, e.g. all calls of a month. */
export function sumCallCosts(costs: CallCostBreakdown[]): CallCostBreakdown {
  const total: CallCostBreakdown = {
    telephonyCost: 0,
    speechProcessingCost: 0,
    llmCost: 0,
    ttsCost: 0,
    storageCost: 0,
    infrastructureCost: 0,
    totalCost: 0,
  };
  for (const cost of costs) {
    for (const key of Object.keys(total) as (keyof CallCostBreakdown)[]) {
      total[key] = round(total[key] + cost[key]);
    }
  }
  return total;
}
