/**
 * The ONLY place where CallAI plan prices and limits are defined.
 * Every page, API route and limit check reads from here.
 *
 * These are configuration values, not final pricing: use lib/billing/costs.ts
 * to measure real provider costs before deciding customer prices.
 */

export type PlanName = "STARTER" | "GROWTH" | "BUSINESS";

export type BillingPlan = {
  plan: PlanName;
  /** Monthly price in INR. `null` = custom pricing. */
  monthlyPrice: number | null;
  /** Voice minutes per billing period. `null` = custom / no fixed limit. */
  includedMinutes: number | null;
  /** New leads per billing period. `null` = custom / no fixed limit. */
  includedLeads: number | null;
  features: string[];
};

export const PLAN_NAMES: readonly PlanName[] = ["STARTER", "GROWTH", "BUSINESS"];

/** Used when a business has no active subscription yet (payments are not live). */
export const DEFAULT_PLAN: PlanName = "STARTER";

function definePlans(plans: Record<PlanName, BillingPlan>) {
  for (const plan of Object.values(plans)) {
    Object.freeze(plan.features);
    Object.freeze(plan);
  }
  return Object.freeze(plans);
}

export const BILLING_PLANS: Readonly<Record<PlanName, Readonly<BillingPlan>>> = definePlans({
  STARTER: {
    plan: "STARTER",
    monthlyPrice: 2999,
    includedMinutes: 500,
    includedLeads: 100,
    features: ["AI voice calls", "Hindi and Hinglish", "Lead qualification", "Call transcripts"],
  },

  GROWTH: {
    plan: "GROWTH",
    monthlyPrice: 6999,
    includedMinutes: 1500,
    includedLeads: 500,
    features: [
      "Everything in Starter",
      "More calling minutes",
      "Follow-ups",
      "AI summaries",
      "Analytics",
    ],
  },

  BUSINESS: {
    plan: "BUSINESS",
    monthlyPrice: null,
    includedMinutes: null,
    includedLeads: null,
    features: ["Custom usage", "Multiple agents", "Advanced analytics", "Priority support"],
  },
});

export function isPlanName(value: unknown): value is PlanName {
  return typeof value === "string" && (PLAN_NAMES as readonly string[]).includes(value);
}

/** Turns a stored plan string (e.g. "growth") into a known plan, or null. */
export function normalizePlanName(value: string | null | undefined): PlanName | null {
  const upper = value?.trim().toUpperCase();
  return isPlanName(upper) ? upper : null;
}

export function getPlan(name: PlanName): Readonly<BillingPlan> {
  return BILLING_PLANS[name];
}

export function listPlans(): Readonly<BillingPlan>[] {
  return PLAN_NAMES.map((name) => BILLING_PLANS[name]);
}

/** "Starter", "Growth", "Business" */
export function planLabel(name: PlanName): string {
  return name.charAt(0) + name.slice(1).toLowerCase();
}

/** 2999 → "₹2,999", null → "Custom" */
export function formatPlanPrice(price: number | null): string {
  return price === null ? "Custom" : `₹${price.toLocaleString("en-IN")}`;
}

/** 1500 → "1,500", null → "Custom" */
export function formatPlanLimit(limit: number | null): string {
  return limit === null ? "Custom" : limit.toLocaleString("en-IN");
}
