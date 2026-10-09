import { ApiError, handleApiError, jsonOk } from "@/lib/api/http";
import { getBusinessSubscription, effectivePlan } from "@/lib/billing/usage";
import { describeError } from "@/lib/security/log";

/**
 * GET /api/billing/subscription
 * Latest subscription of the signed-in business (`null` if none yet).
 * `plan` is the plan whose limits apply right now.
 */
export async function GET() {
  try {
    const subscription = await getBusinessSubscription();
    return jsonOk({ subscription, plan: effectivePlan(subscription) });
  } catch (error) {
    if (error instanceof ApiError) return handleApiError(error);
    console.error("[billing] failed to load subscription", describeError(error));
    return handleApiError(new ApiError(500, "Could not load subscription. Please try again."));
  }
}
