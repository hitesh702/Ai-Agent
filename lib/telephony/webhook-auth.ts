import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Per-call tokens for provider webhooks.
 *
 * When CallAI starts a call it gives Vapi a token signed with AUTH_SECRET for
 * that exact call (sent back as a header on every webhook). A webhook is only
 * applied when the token matches the call it claims to be about, so knowing a
 * call ID is never enough to change another business's call.
 */
export const CALL_WEBHOOK_TOKEN_HEADER = "x-callai-webhook-token";

export function signCallToken(purpose: string, callId: string): string | null {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret) return null;
  return createHmac("sha256", secret).update(`${purpose}:${callId}`).digest("hex");
}

export function verifyCallToken(
  purpose: string,
  callId: string,
  token: string | null | undefined,
): boolean {
  const expected = signCallToken(purpose, callId);
  if (!expected || !token) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function callWebhookToken(callId: string): string | null {
  return signCallToken("call-webhook", callId);
}

export function isValidCallWebhookToken(callId: string, token: string | null | undefined): boolean {
  return verifyCallToken("call-webhook", callId, token);
}
