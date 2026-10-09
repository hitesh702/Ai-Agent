import { ApiError, handleApiError, jsonOk } from "@/lib/api/http";
import { applyVerifiedVapiWebhook } from "@/lib/telephony/sync";
import { CALL_WEBHOOK_TOKEN_HEADER } from "@/lib/telephony/webhook-auth";
import { readWebhookBody, recordWebhookRejection } from "@/lib/telephony/webhook-guard";

/** Transcript-focused webhook — persists transcript/summary from provider payload. */
export async function POST(request: Request) {
  try {
    const read = await readWebhookBody(request);
    if (!read.ok) throw new ApiError(read.status, read.error);

    const token = request.headers.get(CALL_WEBHOOK_TOKEN_HEADER);
    if ((await applyVerifiedVapiWebhook(read.body, token)) === "unauthorized") {
      await recordWebhookRejection(request, "transcript");
      throw new ApiError(401, "Unauthorized");
    }
    return jsonOk({ received: true, kind: "transcript" });
  } catch (error) {
    return handleApiError(error);
  }
}
