import { isProviderUuid } from "@/lib/telephony/provider-errors";
import { CALL_WEBHOOK_TOKEN_HEADER } from "@/lib/telephony/webhook-auth";

/** Production paths. The host comes from APP_URL or VAPI_SERVER_URL, not from the request. */
export const VAPI_CALL_WEBHOOK_PATH = "/api/webhooks/vapi";
export const VAPI_TOOL_WEBHOOK_PATH = "/api/webhooks/vapi/tools";

export function vapiPublicUrl(baseUrl: string, path: string): string {
  return `${baseUrl.trim().replace(/\/$/, "")}${path}`;
}

/**
 * Call events are sent to one server URL. Vapi's priority is function tool,
 * then assistant, then phone number, then organization
 * (docs.vapi.ai/server-url/setting-server-urls, read 13 December 2026).
 *
 * This app does not send a saved assistant id, a phone-number server block,
 * or an organization server block. When a public base URL is configured, the
 * URL is placed on the transient assistant in POST /call. Official
 * server-authentication docs say an organization credential is not attached
 * to a server URL supplied on that request. No credential id is sent here:
 * none is configured in this repository, and an invented id would not make
 * the inline URL inherit the organization credential.
 */
export function vapiCallServer(baseUrl: string | undefined, webhookToken: string | null) {
  const trimmed = baseUrl?.trim();
  if (!trimmed) return undefined;
  return {
    url: vapiPublicUrl(trimmed, VAPI_CALL_WEBHOOK_PATH),
    timeoutSeconds: 20,
    ...(webhookToken ? { headers: { [CALL_WEBHOOK_TOKEN_HEADER]: webhookToken } } : {}),
  };
}

export type SavedAssistantBlock =
  | { ok: true; mode: "transient" | "saved" }
  | { ok: false; code: "missing_assistant_id" | "missing_webhook_secret" | "saved_assistant_unverified" };

/**
 * `true` asks for the saved assistant but still refuses to dial, because the
 * dashboard HMAC credential has not been confirmed.
 * `confirmed` is the operator switch after that dashboard credential and
 * server URL exist. The per-call token is then sent only in that call's
 * metadata, not stored on the shared assistant, and the inline server URL
 * is omitted so Vapi can attach the saved credential.
 */
export function savedAssistantMigration(
  env: Record<string, string | undefined> = process.env,
): SavedAssistantBlock {
  const flag = env.VAPI_SAVED_ASSISTANT?.trim().toLowerCase();
  if (flag !== "true" && flag !== "confirmed") {
    return { ok: true, mode: "transient" };
  }
  const assistantId = env.VAPI_ASSISTANT_ID?.trim() ?? "";
  if (!isProviderUuid(assistantId)) return { ok: false, code: "missing_assistant_id" };
  if ((env.VAPI_WEBHOOK_SECRET?.trim() ?? "").length < 16) {
    return { ok: false, code: "missing_webhook_secret" };
  }
  if (flag === "confirmed") return { ok: true, mode: "saved" };
  return { ok: false, code: "saved_assistant_unverified" };
}

/**
 * Saved-assistant request. The server URL and tool URL stay on the dashboard
 * assistant so Vapi can attach the HMAC credential. This request does not
 * include those URLs, a credential id, or a token shared by every call.
 * Recording is forced off for this call.
 */
export function savedAssistantCallPreview(input: {
  assistantId: string;
  phoneNumberId: string;
  callId: string;
  customerNumber: string;
  customerName: string;
  callWebhookToken: string;
}) {
  if (!isProviderUuid(input.assistantId)) {
    throw new Error("VAPI_ASSISTANT_ID must be the saved assistant UUID");
  }
  if (!/^[0-9a-f]{64}$/i.test(input.callWebhookToken)) {
    throw new Error("A per-call webhook token is required");
  }
  return {
    phoneNumberId: input.phoneNumberId,
    customer: { number: input.customerNumber, name: input.customerName },
    assistantId: input.assistantId,
    assistantOverrides: {
      recordingEnabled: false,
      artifactPlan: {
        recordingEnabled: false,
        videoRecordingEnabled: false,
      },
      metadata: {
        callaiCallId: input.callId,
        callWebhookToken: input.callWebhookToken,
      },
    },
  };
}

export function savedAssistantFailureMessage(code: Exclude<SavedAssistantBlock, { ok: true }>["code"]): string {
  if (code === "missing_assistant_id") {
    return "Saved assistant mode needs VAPI_ASSISTANT_ID to be the assistant UUID. The call was not placed.";
  }
  if (code === "missing_webhook_secret") {
    return "Saved assistant mode needs VAPI_WEBHOOK_SECRET. The HMAC credential stays in the Vapi dashboard. The call was not placed.";
  }
  return "Saved assistant mode is not active. The dashboard server URL and HMAC credential are not verified, and the per-call token cannot be stored on a shared assistant. The call was not placed.";
}
