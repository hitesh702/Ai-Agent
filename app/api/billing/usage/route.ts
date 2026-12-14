import { ApiError, handleApiError, jsonOk } from "@/lib/api/http";
import { getBusinessUsage } from "@/lib/billing/usage";
import { describeError } from "@/lib/security/log";

/**
 * GET /api/billing/usage
 * Usage of the signed-in business only. Any businessId in the request is ignored.
 */
export async function GET() {
  try {
    const usage = await getBusinessUsage();
    return jsonOk({
      plan: usage.plan,
      hasActiveSubscription: usage.hasActiveSubscription,
      periodStart: usage.periodStart,
      periodEnd: usage.periodEnd,
      minutesUsed: usage.minutesUsed,
      includedMinutes: usage.includedMinutes,
      leadsUsed: usage.leadsUsed,
      includedLeads: usage.includedLeads,
      agentsUsed: usage.agentsUsed,
      includedAgents: usage.includedAgents,
      callsUsed: usage.callsUsed,
    });
  } catch (error) {
    if (error instanceof ApiError) return handleApiError(error);
    console.error("[billing] failed to load usage", describeError(error));
    return handleApiError(new ApiError(500, "Could not load usage. Please try again."));
  }
}
