import { z } from "zod";
import { handleApiError, jsonOk, parseJsonBody, requireApiBusiness } from "@/lib/api/http";
import { requestCycleEndCancellation } from "@/lib/billing/cancellation";
import {
  cancelRazorpaySubscription,
  fetchRazorpaySubscription,
} from "@/lib/billing/razorpay/subscription";

export const runtime = "nodejs";

const bodySchema = z.object({ confirm: z.literal(true) }).strict();

function viewOf(remote: { status?: string; current_end?: number | null }) {
  const end = typeof remote.current_end === "number" ? new Date(remote.current_end * 1000) : null;
  return { status: String(remote.status ?? ""), currentEnd: end };
}

export async function POST(request: Request) {
  try {
    const { business } = await requireApiBusiness();
    const body = await parseJsonBody(request, bodySchema);
    const result = await requestCycleEndCancellation({
      businessId: business.id,
      confirm: body.confirm,
      gateway: {
        async fetch(subscriptionId) {
          return viewOf(await fetchRazorpaySubscription(subscriptionId));
        },
        async cancelAtCycleEnd(subscriptionId) {
          return viewOf(await cancelRazorpaySubscription(subscriptionId, true));
        },
      },
    });
    return jsonOk({
      status: result.status,
      effectiveAt: result.effectiveAt.toISOString(),
      duplicate: result.duplicate,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
