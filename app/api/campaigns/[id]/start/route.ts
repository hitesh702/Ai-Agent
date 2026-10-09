import {
  handleApiError,
  jsonOk,
  parseId,
  parseJsonBody,
  requireApiBusiness,
} from "@/lib/api/http";
import { campaignStartSchema } from "@/lib/api/schemas";
import { startCampaign } from "@/lib/campaigns/lifecycle";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

type Ctx = { params: Promise<{ id: string }> };

/** Start a READY (or FAILED) campaign. Body must be { "confirm": true }. Paused campaigns use /resume. */
export async function POST(request: Request, context: Ctx) {
  try {
    const id = parseId((await context.params).id);
    const { business } = await requireApiBusiness();
    const body = await parseJsonBody(request, campaignStartSchema);
    await enforceRateLimit(RATE_LIMITS.startCampaign, business.id);
    return jsonOk(await startCampaign(business.id, id, body.confirm));
  } catch (error) {
    return handleApiError(error);
  }
}
