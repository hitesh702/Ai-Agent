import { handleApiError, hasValidCronSecret, jsonError, jsonOk } from "@/lib/api/http";
import { alertOnOperationalStatus, collectOperationalStatus } from "@/lib/ops/status";

/** Cron-only operational counts. The public health route stays GET /api/monitoring. */
export async function GET(request: Request) {
  try {
    if (!hasValidCronSecret(request)) return jsonError(401, "Unauthorized");
    const status = await collectOperationalStatus();
    const alerts = await alertOnOperationalStatus(status);
    return jsonOk({ ...status, alerts });
  } catch (error) {
    return handleApiError(error);
  }
}
