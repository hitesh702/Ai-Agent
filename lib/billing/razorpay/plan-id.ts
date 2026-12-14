import { ApiError } from "@/lib/api/http";

/** Razorpay plan ids look like plan_Ab12Cd34. Item ids and quoted values are rejected. */
const PLAN_ID_PATTERN = /^plan_[A-Za-z0-9]+$/;

/**
 * Plan id sent by checkout. Trims surrounding whitespace and throws when the
 * variable is empty. This is the only resolution checkout uses.
 */
export function checkoutPlanId(plan: "STARTER" | "GROWTH"): string {
  const planId = plan === "STARTER"
    ? process.env.RAZORPAY_STARTER_PLAN_ID
    : process.env.RAZORPAY_GROWTH_PLAN_ID;
  if (!planId?.trim()) throw new ApiError(500, `Razorpay ${plan} plan is not configured`);
  return planId.trim();
}

export function isCheckoutPlanIdFormat(planId: string): boolean {
  return PLAN_ID_PATTERN.test(planId);
}
