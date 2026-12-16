import { handleApiError, hasValidCronSecret, jsonError, jsonOk } from "@/lib/api/http";
import { runIndexPreflight } from "@/lib/ops/index-preflight";

/** Read-only index and duplicate report. It does not repair data. */
export async function GET(request: Request) {
  try {
    if (!hasValidCronSecret(request)) return jsonError(401, "Unauthorized");
    return jsonOk(await runIndexPreflight());
  } catch (error) {
    return handleApiError(error);
  }
}
