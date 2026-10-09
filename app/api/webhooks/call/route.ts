import { ApiError, handleApiError, jsonOk } from "@/lib/api/http";
import { applyVerifiedVapiWebhook } from "@/lib/telephony/sync";
import { CALL_WEBHOOK_TOKEN_HEADER } from "@/lib/telephony/webhook-auth";
import { readWebhookBody, recordWebhookRejection } from "@/lib/telephony/webhook-guard";

export async function POST(request: Request) {
  try {
    const read = await readWebhookBody(request);
    if (!read.ok) throw new ApiError(read.status, read.error);
    const body = read.body;

    const message = body.message as Record<string, unknown> | undefined;
    const type = message?.type || body.type;

    if (
      type === "end-of-call-report" ||
      type === "status-update" ||
      type === "call" ||
      !type
    ) {
      const token = request.headers.get(CALL_WEBHOOK_TOKEN_HEADER);
      if ((await applyVerifiedVapiWebhook(body, token)) === "unauthorized") {
        await recordWebhookRejection(request, "call");
        throw new ApiError(401, "Unauthorized");
      }
    }

    return jsonOk({ received: true, type: typeof type === "string" ? type : null });
  } catch (error) {
    return handleApiError(error);
  }
}
