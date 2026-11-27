/**
 * Shared request checks for provider webhook routes (app/api/webhooks/*).
 *
 * Authenticity is proven by the per-call token (lib/telephony/webhook-auth.ts),
 * sent by Vapi through `assistant.server.headers` — the method Vapi documents
 * for server URLs supplied in the API request. This file only adds:
 *   - a body size cap and JSON envelope validation before anything is used
 *   - blocking of IPs that keep sending webhooks that fail verification
 * Only rejected webhooks are counted, so genuine Vapi traffic is never limited.
 */
import { ApiError } from "@/lib/api/errors";
import { webhookEnvelopeSchema } from "@/lib/api/schemas";
import { securityLog } from "@/lib/security/log";
import { consumeRateLimit, isRateLimited, RATE_LIMITS } from "@/lib/security/rate-limit";
import { getClientIp } from "@/lib/security/request";

/** End-of-call reports include the full transcript and messages, so allow more than normal API bodies. */
export const MAX_WEBHOOK_BODY_BYTES = 2_000_000;

export type WebhookRead =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: 400 | 413 | 429 | 503; error: string };

export async function readWebhookBody(request: Request): Promise<WebhookRead> {
  const ip = getClientIp(request.headers);
  try {
    if (ip && (await isRateLimited(RATE_LIMITS.webhookFailures, ip))) {
      securityLog("warn", "rate_limit.exceeded", { rule: RATE_LIMITS.webhookFailures.name, ip });
      return { ok: false, status: 429, error: "Too many requests" };
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) {
      return { ok: false, status: 503, error: "Security check temporarily unavailable" };
    }
    throw error;
  }

  if (Number(request.headers.get("content-length") ?? 0) > MAX_WEBHOOK_BODY_BYTES) {
    return { ok: false, status: 413, error: "Request body is too large" };
  }

  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON body" };
  }
  if (Buffer.byteLength(text, "utf8") > MAX_WEBHOOK_BODY_BYTES) {
    return { ok: false, status: 413, error: "Request body is too large" };
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON body" };
  }

  const parsed = webhookEnvelopeSchema.safeParse(json);
  if (!parsed.success || Array.isArray(json)) {
    return { ok: false, status: 400, error: "Invalid webhook payload" };
  }
  return { ok: true, body: parsed.data as Record<string, unknown> };
}

/** Log a webhook that failed verification and count it against the sender's IP. */
export async function recordWebhookRejection(request: Request, route: string) {
  const ip = getClientIp(request.headers);
  securityLog("warn", "webhook.rejected", { route, ip });
  if (!ip) return;
  try {
    await consumeRateLimit(RATE_LIMITS.webhookFailures, ip);
  } catch (error) {
    // The event is already rejected. A counter outage must not replace that 401.
    securityLog("error", "rate_limit.error", {
      rule: RATE_LIMITS.webhookFailures.name,
      error: error instanceof Error ? error.name : "error",
    });
  }
}
