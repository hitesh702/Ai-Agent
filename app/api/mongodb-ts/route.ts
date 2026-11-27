import { ApiError, handleApiError, jsonOk, requireApiBusiness } from "@/lib/api/http";
import { connectMongoDB } from "@/lib/mongodb";
import { assertOperatorDiagnostic } from "@/lib/security/diagnostics";
import { describeError, securityLog } from "@/lib/security/log";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FLAG = "ENABLE_DB_DIAGNOSTICS";

export async function GET(request: Request) {
  try {
    assertOperatorDiagnostic(request, FLAG);
    const { business } = await requireApiBusiness();
    await enforceRateLimit(RATE_LIMITS.dbDiagnostic, business.id);
    await connectMongoDB();
    return jsonOk({ status: "up" });
  } catch (error) {
    if (error instanceof ApiError) return handleApiError(error);
    securityLog("error", "server.error", { action: "db-diagnostic", error: describeError(error) });
    return handleApiError(new ApiError(503, "Database check failed"));
  }
}
