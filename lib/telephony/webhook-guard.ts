/**
 * Shared request checks for provider webhook routes (app/api/webhooks/*).
 *
 * The per-call token in lib/telephony/webhook-auth.ts is checked by the route
 * after this read. Signature verification uses the raw body text, before
 * JSON.parse. In production a missing, malformed, invalid, or stale
 * x-signature is rejected here, so the route cannot update a call or billing.
 * See vapi-signature.ts for the documented Vapi contract.
 * This file also:
 *   - caps the body size and checks the JSON envelope before anything is used
 *   - blocks a known client IP that keeps sending webhooks that fail verification
 * Only rejected webhooks from that IP are counted. A shared failure counter is not
 * used, because it would let forged requests lock out valid provider webhooks.
 * Genuine Vapi traffic is never limited. Without a trusted client IP, each bad
 * signature is still rejected and does not update a call.
 */
import { ApiError } from "@/lib/api/errors";
import { webhookEnvelopeSchema } from "@/lib/api/schemas";
import { securityLog } from "@/lib/security/log";
import { consumeRateLimit, isRateLimited, RATE_LIMITS } from "@/lib/security/rate-limit";
import { getClientIp } from "@/lib/security/request";
import { VAPI_SIGNATURE_HEADER, VAPI_TIMESTAMP_HEADER, verifyVapiSignature } from "@/lib/telephony/vapi-signature";

/** End-of-call reports include the full transcript and messages, so allow more than normal API bodies. */
export const MAX_WEBHOOK_BODY_BYTES = 2_000_000;

export type WebhookRead =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: 400 | 401 | 413 | 429 | 503; error: string };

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

  if (
    verifyVapiSignature({
      rawBody: text,
      signature: request.headers.get(VAPI_SIGNATURE_HEADER),
      timestamp: request.headers.get(VAPI_TIMESTAMP_HEADER),
    }) === "rejected"
  ) {
    securityLog("warn", "webhook.rejected", { route: "vapi-signature", ip });
    if (ip) {
      try {
        await consumeRateLimit(RATE_LIMITS.webhookFailures, ip);
      } catch (error) {
        securityLog("error", "rate_limit.error", {
          rule: RATE_LIMITS.webhookFailures.name,
          error: error instanceof Error ? error.name : "error",
        });
      }
    }
    return { ok: false, status: 401, error: "Unauthorized" };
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
