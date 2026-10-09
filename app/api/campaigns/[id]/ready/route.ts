import {
  handleApiError,
  jsonOk,
  parseId,
  requireApiBusiness,
} from "@/lib/api/http";
import { markCampaignReady } from "@/lib/campaigns/lifecycle";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: Ctx) {
  try {
    const id = parseId((await context.params).id);
    const { business } = await requireApiBusiness();
    return jsonOk(await markCampaignReady(business.id, id));
  } catch (error) {
    return handleApiError(error);
  }
}
