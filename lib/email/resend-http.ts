import { randomUUID } from "node:crypto";
import { addressFromHeader, isDeliverableAddress } from "@/lib/email/address";
import { EmailDeliveryError, type EmailFailureCategory } from "@/lib/email/errors";
import type { SendEmailInput, SendEmailResult } from "@/lib/email/types";

const RESEND_URL = "https://api.resend.com/emails";
const TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;

function resendConfig() {
  const key = process.env.RESEND_API_KEY?.trim() ?? "";
  const from = process.env.RESEND_FROM_EMAIL?.trim() ?? "";
  const replyTo = process.env.EMAIL_REPLY_TO?.trim() ?? "";
  if (key.length < 32 || !from || !isDeliverableAddress(addressFromHeader(from))) {
    throw new Error("Resend email service is not configured");
  }
  if (replyTo && !isDeliverableAddress(replyTo)) {
    throw new Error("EMAIL_REPLY_TO is not a valid address");
  }
  const fromHeader = from.includes("<") ? from : `Smartcall <${from}>`;
  return { key, fromHeader, replyTo };
}

function categoryForStatus(status: number): EmailFailureCategory {
  if (status === 401 || status === 403) return "authentication";
  if (status === 429) return "rate_limit";
  if (status === 408) return "timeout";
  if (status >= 500) return "unavailable";
  return "rejected";
}

function categoryForThrown(error: unknown): EmailFailureCategory {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "timeout";
  }
  return "network";
}

function retryDelay(attempt: number, retryAfterSeconds: number | null): number {
  if (process.env.NODE_ENV === "test") return 0;
  if (retryAfterSeconds !== null && retryAfterSeconds >= 0 && retryAfterSeconds <= 2) {
    return retryAfterSeconds * 1000;
  }
  return attempt === 1 ? 250 : 750;
}

function retryAfterSeconds(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw);
  return Number.isFinite(seconds) ? seconds : null;
}

async function responseId(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { id?: unknown };
    return typeof body.id === "string" && body.id.trim() ? body.id.trim() : null;
  } catch {
    return null;
  }
}

/**
 * HTTPS send to Resend. Retries reuse one Idempotency-Key so a timeout after
 * acceptance does not create a second message. A failure does not call SMTP.
 */
export async function sendViaResend(input: SendEmailInput): Promise<SendEmailResult> {
  const config = resendConfig();
  const idempotencyKey = randomUUID();
  const payload: Record<string, string | string[]> = {
    from: config.fromHeader,
    to: [input.to],
    subject: input.subject,
    html: input.html,
  };
  if (input.text) payload.text = input.text;
  if (config.replyTo) payload.reply_to = config.replyTo;

  let category: EmailFailureCategory = "unavailable";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(RESEND_URL, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${config.key}`,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(payload),
      });
      if (response.ok) {
        const id = await responseId(response);
        if (!id) {
          throw new EmailDeliveryError("Email provider returned no message ID", "rejected", "resend");
        }
        return { id, provider: "resend", accepted: true };
      }
      category = categoryForStatus(response.status);
      await response.body?.cancel().catch(() => undefined);
      if (!new Set([408, 429, 500, 502, 503, 504]).has(response.status) || attempt === MAX_ATTEMPTS) {
        throw new EmailDeliveryError("Unable to send email", category, "resend");
      }
      await delay(retryDelay(attempt, retryAfterSeconds(response)));
    } catch (error) {
      if (error instanceof EmailDeliveryError) throw error;
      category = categoryForThrown(error);
      if (attempt === MAX_ATTEMPTS) {
        throw new EmailDeliveryError("Unable to send email", category, "resend");
      }
      await delay(retryDelay(attempt, null));
    }
  }

  throw new EmailDeliveryError("Unable to send email", category, "resend");
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}
