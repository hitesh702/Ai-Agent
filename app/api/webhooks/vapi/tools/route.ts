import { NextResponse } from "next/server";
import {
  handleAppointmentToolWebhook,
  TOOL_TOKEN_HEADER,
} from "@/lib/appointments/agent-tools";
import { describeError } from "@/lib/security/log";
import { readWebhookBody, recordWebhookRejection } from "@/lib/telephony/webhook-guard";

/** Vapi function-tool calls (appointment slots / booking) during a live call. */
export async function POST(request: Request) {
  const read = await readWebhookBody(request);
  if (!read.ok) {
    return NextResponse.json({ error: read.error }, { status: read.status });
  }

  try {
    const { status, body } = await handleAppointmentToolWebhook(
      read.body,
      request.headers.get(TOOL_TOKEN_HEADER),
    );
    if (status === 401) await recordWebhookRejection(request, "vapi-tools");
    return NextResponse.json(body, { status });
  } catch (error) {
    console.error("[appointments] tool webhook failed", describeError(error));
    return NextResponse.json({ error: "Tool request failed" }, { status: 500 });
  }
}
