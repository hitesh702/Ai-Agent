import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Official Vapi HMAC defaults, read 13 December 2026 from
 * https://docs.vapi.ai/server-url/end-of-call-report
 * and the HMAC plan on https://docs.vapi.ai/api-reference/assistants/create
 *
 * Header: x-signature
 * Timestamp header: x-timestamp, Unix time in milliseconds
 * Algorithm: HMAC-SHA256. The API marks algorithm as required and the
 * verification example uses sha256.
 * Encoding: hex, with no signature prefix
 * Signed text: `${timestamp}.${raw body}` using the timestamp header exactly
 * Secret: VAPI_WEBHOOK_SECRET as written (not base64)
 * Compare: timing-safe equality
 *
 * Vapi requires rejecting a timestamp outside a short window and does not
 * publish the length. Retries reuse the original timestamp. This app's
 * outbound server block sets timeoutSeconds to 20 and does not set
 * backoffPlan. The documented default is one attempt (maxRetries 0). Five
 * minutes is longer than that 20 second timeout and the zero retry delay,
 * and it leaves room for clock skew. It is not sized for the API maximum
 * backoff (maxRetries 10, exponential, baseDelaySeconds 10), which this
 * payload does not enable.
 *
 * The live Vapi dashboard was not opened. The credential must use these
 * defaults, with algorithm sha256, or production requests will be rejected.
 */
export const VAPI_SIGNATURE_HEADER = "x-signature";
export const VAPI_TIMESTAMP_HEADER = "x-timestamp";
export const VAPI_SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;

export type VapiSignatureResult = "accepted" | "rejected" | "not_configured";

export function verifyVapiSignature(input: {
  rawBody: string;
  signature: string | null | undefined;
  timestamp: string | null | undefined;
  secret?: string;
  mode?: "production" | "development";
  nowMs?: number;
}): VapiSignatureResult {
  const secret = (input.secret ?? process.env.VAPI_WEBHOOK_SECRET ?? "").trim();
  const mode = input.mode ?? (process.env.NODE_ENV === "production" ? "production" : "development");
  if (!secret) return mode === "production" ? "rejected" : "not_configured";

  const signature = input.signature ?? "";
  const timestamp = input.timestamp ?? "";
  if (!/^[0-9a-f]{64}$/.test(signature)) return "rejected";
  if (!/^\d{1,16}$/.test(timestamp)) return "rejected";

  const signedAt = Number(timestamp);
  const now = input.nowMs ?? Date.now();
  if (!Number.isSafeInteger(signedAt) || Math.abs(now - signedAt) > VAPI_SIGNATURE_MAX_AGE_MS) {
    return "rejected";
  }

  const expected = createHmac("sha256", secret).update(`${timestamp}.${input.rawBody}`).digest("hex");
  const left = Buffer.from(expected);
  const right = Buffer.from(signature);
  if (left.length !== right.length) return "rejected";
  return timingSafeEqual(left, right) ? "accepted" : "rejected";
}
