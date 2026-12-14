import type { NextRequest } from "next/server";
import { ApiError, handleApiError, jsonOk, requireApiBusiness } from "@/lib/api/http";
import { analyticsQuerySchema, getAnalytics } from "@/lib/analytics/analytics";
import { requirePlanFeature } from "@/lib/billing/entitlements";
import { describeError } from "@/lib/security/log";

/**
 * GET /api/analytics?range=today|7d|30d
 * GET /api/analytics?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
 * The business always comes from the signed-in user, never from the query.
 */
export async function GET(request: NextRequest) {
  try {
    const { business } = await requireApiBusiness();
    const params = request.nextUrl.searchParams;
    const query = analyticsQuerySchema.safeParse({
      range: params.get("range") || undefined,
      startDate: params.get("startDate") || undefined,
      endDate: params.get("endDate") || undefined,
    });
    if (!query.success) {
      throw new ApiError(400, query.error.issues[0]?.message ?? "Invalid analytics filter");
    }
    const advanced = query.data.range === "7d" || query.data.range === "30d" || query.data.range === "custom"
      || Boolean(query.data.startDate);
    await requirePlanFeature(business.id, advanced ? "advanced_analytics" : "basic_analytics");

    return jsonOk(await getAnalytics(business.id, query.data));
  } catch (error) {
    if (error instanceof ApiError) return handleApiError(error);
    console.error("[analytics] failed to load analytics", describeError(error));
    return handleApiError(new ApiError(500, "Could not load analytics. Please try again."));
  }
}
