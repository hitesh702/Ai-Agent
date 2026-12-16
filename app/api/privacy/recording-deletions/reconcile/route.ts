import {
  handleApiError,
  hasValidCronSecret,
  jsonOk,
  requireApiBusiness,
} from "@/lib/api/http";
import { reconcileRecordingDeletions, requeueExhaustedRecordingDeletions } from "@/lib/privacy/recording-deletion";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

/**
 * Retry recording deletions whose provider result is still uncertain.
 * Auth: `x-cron-secret: $CRON_SECRET` for all businesses, otherwise the session business only.
 *
 * Hosted execution is not configured in this repository and has not been verified.
 */
export async function POST(request: Request) {
  try {
    if (hasValidCronSecret(request)) {
      const requeue = new URL(request.url).searchParams.get("requeue") === "exhausted";
      const revived = requeue ? await requeueExhaustedRecordingDeletions() : { requeued: 0 };
      const summary = await reconcileRecordingDeletions();
      return jsonOk({ scope: "all", ...revived, ...summary });
    }

    const { business } = await requireApiBusiness();
    await enforceRateLimit(RATE_LIMITS.processQueue, business.id);
    const summary = await reconcileRecordingDeletions({ businessId: business.id });
    return jsonOk({ scope: "authenticated", ...summary });
  } catch (error) {
    return handleApiError(error);
  }
}
