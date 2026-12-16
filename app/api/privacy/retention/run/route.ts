import { handleApiError, hasValidCronSecret, jsonError, jsonOk } from "@/lib/api/http";
import { runScheduledRetention } from "@/lib/privacy/retention-schedule";
import { noteOperationalSignal } from "@/lib/ops/signals";

/**
 * Data retention does not run unless RETENTION_JOB_ENABLED=true.
 * Auth is the cron secret only. A signed-in session cannot start a destructive pass.
 * Periods are application defaults, not a legal retention policy.
 */
export async function POST(request: Request) {
  try {
    if (!hasValidCronSecret(request)) {
      return jsonError(401, "Unauthorized");
    }
    const summary = await runScheduledRetention();
    return jsonOk(summary);
  } catch (error) {
    await noteOperationalSignal("cron");
    return handleApiError(error);
  }
}
