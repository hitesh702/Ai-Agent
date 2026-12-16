import { ApiError } from "@/lib/api/http";
import { paymentEnvironment, planIdFor, validateRazorpayKeys } from "@/lib/billing/razorpay/environment";

/** Razorpay plan ids look like plan_Ab12Cd34. Item ids and quoted values are rejected. */
const PLAN_ID_PATTERN = /^plan_[A-Za-z0-9]+$/;

/**
 * Plan id sent by checkout for the active payment environment.
 * Test Mode reads RAZORPAY_STARTER_PLAN_ID and RAZORPAY_GROWTH_PLAN_ID.
 * Live Mode reads the RAZORPAY_LIVE_* plan ids.
 */
export function checkoutPlanId(plan: "STARTER" | "GROWTH"): string {
  try {
    validateRazorpayKeys();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Razorpay is not configured";
    throw new ApiError(500, message);
  }
  const planId = planIdFor(plan);
  if (!planId) {
    throw new ApiError(500, `Razorpay ${plan} plan is not configured for ${paymentEnvironment()} mode`);
  }
  if (!PLAN_ID_PATTERN.test(planId)) {
    throw new ApiError(500, `Razorpay ${plan} plan id is not valid`);
  }
  return planId;
}

export function isCheckoutPlanIdFormat(planId: string): boolean {
  return PLAN_ID_PATTERN.test(planId);
}
