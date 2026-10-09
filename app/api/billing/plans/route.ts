import { ApiError, handleApiError, jsonOk, requireApiBusiness } from "@/lib/api/http";
import { listPlans } from "@/lib/billing/plans";
import { describeError } from "@/lib/security/log";

/**
 * GET /api/billing/plans
 * Read-only: plans come from lib/billing/plans.ts and cannot be changed through the API.
 */
export async function GET() {
  try {
    await requireApiBusiness();
    return jsonOk({ plans: listPlans() });
  } catch (error) {
    if (error instanceof ApiError) return handleApiError(error);
    console.error("[billing] failed to load plans", describeError(error));
    return handleApiError(new ApiError(500, "Could not load plans. Please try again."));
  }
}
