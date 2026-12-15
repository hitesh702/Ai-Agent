import {
  ApiError,
  handleApiError,
  jsonOk,
  parseId,
  requireApiBusiness,
} from "@/lib/api/http";
import { getCallSummaryForBusiness } from "@/lib/ai/summarize-call";
import { presentCalls } from "@/lib/calls/recording";
import { prisma } from "@/lib/db";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Ctx) {
  try {
    const id = parseId((await context.params).id);
    const { business } = await requireApiBusiness();

    const call = await prisma.call.findFirst({
      where: { id, businessId: business.id },
      include: { agent: true, lead: true, result: true },
    });
    if (!call) throw new ApiError(404, "Call not found");

    const aiSummary = await getCallSummaryForBusiness(business.id, call.id);
    const [visible] = await presentCalls(business.id, [call]);
    return jsonOk({ ...visible, aiSummary });
  } catch (error) {
    return handleApiError(error);
  }
}
