/**
 * The only place where Smartcall plan prices, limits and feature entitlements
 * are defined. Pages, checkout and server checks read from here.
 */

export type PlanName = "STARTER" | "GROWTH" | "BUSINESS";

export type PlanFeature =
  | "transcripts"
  | "summaries"
  | "qualification"
  | "knowledge"
  | "basic_analytics"
  | "standard_support"
  | "csv_import"
  | "campaigns"
  | "followups"
  | "appointments"
  | "advanced_analytics"
  | "priority_support";

export type BillingPlan = {
  plan: PlanName;
  /**
   * Price in INR for one Razorpay cycle. `null` = custom pricing, no checkout.
   * This is not a cycle length. The period is Razorpay current_start/current_end.
   */
  monthlyPrice: number | null;
  /** Voice minutes per billing period. `null` = custom / no fixed limit. */
  includedMinutes: number | null;
  /** New leads per billing period. `null` = custom / no fixed limit. */
  includedLeads: number | null;
  /** AI agents the business may keep. `null` = custom / no fixed limit. */
  includedAgents: number | null;
  features: readonly PlanFeature[];
};

export const FEATURE_LABELS: Readonly<Record<PlanFeature, string>> = {
  transcripts: "Call transcripts",
  summaries: "AI summaries",
  qualification: "Lead qualification",
  knowledge: "Business knowledge base",
  basic_analytics: "Basic analytics",
  standard_support: "Standard support",
  csv_import: "CSV import",
  campaigns: "Bulk calling campaigns",
  followups: "Automatic follow-ups",
  appointments: "Appointment booking",
  advanced_analytics: "Advanced analytics",
  priority_support: "Priority support",
};

const STARTER_FEATURES = [
  "transcripts",
  "summaries",
  "qualification",
  "knowledge",
  "basic_analytics",
  "standard_support",
] as const satisfies readonly PlanFeature[];

const GROWTH_FEATURES = [
  ...STARTER_FEATURES,
  "csv_import",
  "campaigns",
  "followups",
  "appointments",
  "advanced_analytics",
  "priority_support",
] as const satisfies readonly PlanFeature[];

export const PLAN_NAMES: readonly PlanName[] = ["STARTER", "GROWTH", "BUSINESS"];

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
    monthlyPrice: 599,
    includedMinutes: 50,
    includedLeads: 100,
    includedAgents: 1,
    features: STARTER_FEATURES,
  },

  GROWTH: {
    plan: "GROWTH",
    monthlyPrice: 1999,
    includedMinutes: 200,
    includedLeads: 500,
    includedAgents: 3,
    features: GROWTH_FEATURES,
  },

  BUSINESS: {
    plan: "BUSINESS",
    monthlyPrice: null,
    includedMinutes: null,
    includedLeads: null,
    includedAgents: null,
    features: GROWTH_FEATURES,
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

/** 599 → "₹599", null → "Custom" */
export function formatPlanPrice(price: number | null): string {
  return price === null ? "Custom" : `₹${price.toLocaleString("en-IN")}`;
}

/** 200 → "200", null → "Custom" */
export function formatPlanLimit(limit: number | null): string {
  return limit === null ? "Custom" : limit.toLocaleString("en-IN");
}

/** Razorpay charges paise. Starter is 59900 and Growth is 199900. */
export function planAmountPaise(plan: PlanName): number | null {
  const price = getPlan(plan).monthlyPrice;
  return price == null ? null : price * 100;
}

export function featureLabel(feature: PlanFeature): string {
  return FEATURE_LABELS[feature];
}

export function planHasFeature(plan: PlanName | null, feature: PlanFeature): boolean {
  return plan !== null && getPlan(plan).features.includes(feature);
}
