import { NextRequest, NextResponse } from "next/server";
import { applyVerifiedVapiWebhook } from "@/lib/telephony/sync";
import { CALL_WEBHOOK_TOKEN_HEADER } from "@/lib/telephony/webhook-auth";
import { readWebhookBody, recordWebhookRejection } from "@/lib/telephony/webhook-guard";

/** Legacy Vapi webhook path — kept for existing APP_URL/VAPI_SERVER_URL configs. */
export async function POST(request: NextRequest) {
  const read = await readWebhookBody(request);
  if (!read.ok) {
    return NextResponse.json({ error: read.error }, { status: read.status });
  }
  const body = read.body;

  const message = body.message as Record<string, unknown> | undefined;
  const type = message?.type;

  if (type === "end-of-call-report" || type === "status-update") {
    const token = request.headers.get(CALL_WEBHOOK_TOKEN_HEADER);
    if ((await applyVerifiedVapiWebhook(body, token)) === "unauthorized") {
      await recordWebhookRejection(request, "vapi");
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  return NextResponse.json({ ok: true });
}
