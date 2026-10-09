import { ApiError, handleApiError, jsonOk } from "@/lib/api/http";
import { applyVerifiedVapiWebhook } from "@/lib/telephony/sync";
import { CALL_WEBHOOK_TOKEN_HEADER } from "@/lib/telephony/webhook-auth";
import { readWebhookBody, recordWebhookRejection } from "@/lib/telephony/webhook-guard";

/** Call status webhook — ringing / in-progress / ended / failed. */
export async function POST(request: Request) {
  try {
    const read = await readWebhookBody(request);
    if (!read.ok) throw new ApiError(read.status, read.error);

    const token = request.headers.get(CALL_WEBHOOK_TOKEN_HEADER);
    if ((await applyVerifiedVapiWebhook(read.body, token)) === "unauthorized") {
      await recordWebhookRejection(request, "call-status");
      throw new ApiError(401, "Unauthorized");
    }
    return jsonOk({ received: true, kind: "call-status" });
  } catch (error) {
    return handleApiError(error);
  }
}
