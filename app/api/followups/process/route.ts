import {
  handleApiError,
  hasValidCronSecret,
  jsonOk,
  requireApiBusiness,
} from "@/lib/api/http";
import { processDueFollowUps } from "@/lib/followups/process";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

/**
 * Process due follow-ups into the safe calling queue.
 * Auth: `x-cron-secret: $CRON_SECRET` for all businesses, otherwise the session business only.
 * Jobs are DB-persistent — restarts do not lose PENDING follow-ups.
 */
export async function POST(request: Request) {
  try {
    if (hasValidCronSecret(request)) {
      const summary = await processDueFollowUps();
      return jsonOk({ scope: "all", ...summary });
    }

    const { business } = await requireApiBusiness();
    await enforceRateLimit(RATE_LIMITS.processQueue, business.id);
    const summary = await processDueFollowUps(new Date(), { businessId: business.id });
    return jsonOk({ scope: "authenticated", ...summary });
  } catch (error) {
    return handleApiError(error);
  }
}
