import {
  handleApiError,
  hasValidCronSecret,
  jsonOk,
  requireApiBusiness,
} from "@/lib/api/http";
import { processRunningCampaigns } from "@/lib/campaigns/queue";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

/**
 * Advance RUNNING campaigns (retries that are now due, calling-window openings, missed webhooks).
 * Auth: `x-cron-secret: $CRON_SECRET` for all businesses, otherwise the session business only.
 */
export async function POST(request: Request) {
  try {
    if (hasValidCronSecret(request)) {
      return jsonOk({ scope: "all", campaigns: await processRunningCampaigns() });
    }

    const { business } = await requireApiBusiness();
    await enforceRateLimit(RATE_LIMITS.processQueue, business.id);
    return jsonOk({
      scope: "authenticated",
      campaigns: await processRunningCampaigns({ businessId: business.id }),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
