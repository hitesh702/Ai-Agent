import { handleApiError, jsonOk, parseId, requireApiBusiness } from "@/lib/api/http";
import { resumeCampaign } from "@/lib/campaigns/lifecycle";
import { enforceRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

type Ctx = { params: Promise<{ id: string }> };

/** PAUSED → RUNNING after re-checking agent, leads, opt-outs and schedule. */
export async function POST(_request: Request, context: Ctx) {
  try {
    const id = parseId((await context.params).id);
    const { business } = await requireApiBusiness();
    await enforceRateLimit(RATE_LIMITS.startCampaign, business.id);
    return jsonOk(await resumeCampaign(business.id, id));
  } catch (error) {
    return handleApiError(error);
  }
}
