import {
  handleApiError,
  hasValidCronSecret,
  jsonOk,
  requireApiBusiness,
} from "@/lib/api/http";
import { reconcilePendingOptOuts } from "@/lib/privacy/opt-out-request";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

/**
 * Retry PENDING opt-out requests whose audit transaction has not committed.
 * Auth: `x-cron-secret: $CRON_SECRET` for all businesses, otherwise the session business only.
 *
 * Hosted execution is not configured in this repository and has not been verified.
 * Required configuration, once a scheduler exists:
 * POST https://<host>/api/privacy/opt-outs/reconcile
 * Header: x-cron-secret: $CRON_SECRET
 * CRON_SECRET must already be at least 16 characters.
 * The existing follow-up and campaign process routes also run this reconciler.
 */
export async function POST(request: Request) {
  try {
    if (hasValidCronSecret(request)) {
      const summary = await reconcilePendingOptOuts();
      return jsonOk({ scope: "all", ...summary });
    }

    const { business } = await requireApiBusiness();
    await enforceRateLimit(RATE_LIMITS.processQueue, business.id);
    const summary = await reconcilePendingOptOuts({ businessId: business.id });
    return jsonOk({ scope: "authenticated", ...summary });
  } catch (error) {
    return handleApiError(error);
  }
}
