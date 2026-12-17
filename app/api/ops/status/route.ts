import { handleApiError, jsonError, jsonOk } from "@/lib/api/http";
import { hasValidOpsMonitoringSecret } from "@/lib/security/monitoring-secret";
import { alertOnOperationalStatus, collectOperationalStatus } from "@/lib/ops/status";

/**
 * Operational counts for production monitoring.
 * Auth is `x-ops-secret` and `OPS_MONITORING_SECRET` only. `CRON_SECRET` does not
 * authorize this route. The public health route stays GET /api/monitoring.
 * Alert delivery runs only after this check and keeps its existing protections.
 */
export async function GET(request: Request) {
  try {
    if (!hasValidOpsMonitoringSecret(request)) return jsonError(401, "Unauthorized");
    const status = await collectOperationalStatus();
    const alerts = await alertOnOperationalStatus(status);
    return jsonOk({ ...status, alerts });
  } catch (error) {
    return handleApiError(error);
  }
}
