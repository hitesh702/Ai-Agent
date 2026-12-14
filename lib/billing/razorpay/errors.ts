/**
 * Razorpay's Node SDK rejects with a plain object, not an Error:
 * `{ statusCode, error: { code, description, reason, field, source, step } }`.
 * Only those fields are copied. Request config, keys, and customer data are dropped.
 */

export type RazorpayErrorDetails = {
  statusCode: number | null;
  code: string | null;
  description: string | null;
  reason: string | null;
  field: string | null;
  source: string | null;
  step: string | null;
};

export type CheckoutFailure = {
  log: Record<string, string | number | null>;
  response: { status: number; message: string } | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function safeText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/rzp_(?:test|live)_[A-Za-z0-9]+/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:key_secret|api[_-]?key|secret)\b\s*[:=]\s*\S+/gi, "[redacted]")
    .trim();
  return cleaned ? cleaned.slice(0, 300) : null;
}

export function razorpayErrorDetails(error: unknown): RazorpayErrorDetails | null {
  if (!isRecord(error)) return null;
  const nested = isRecord(error.error) ? error.error : {};
  const statusCode = typeof error.statusCode === "number" ? error.statusCode : null;
  const code = safeText(nested.code);
  const description = safeText(nested.description);
  if (statusCode === null && code === null && description === null) return null;
  return {
    statusCode,
    code,
    description,
    reason: safeText(nested.reason),
    field: safeText(nested.field),
    source: safeText(nested.source),
    step: safeText(nested.step),
  };
}

function publicMessage(details: RazorpayErrorDetails): string {
  const description = details.description ?? "";
  if (details.statusCode === 401) {
    return "Razorpay rejected the API credentials. Use a key id and secret from the same Test or Live mode.";
  }
  if (/id provided is invalid|could not be found|does not exist|no such plan/i.test(description)) {
    return "Razorpay could not find this plan. Create it in the same mode as the API key and use that plan ID.";
  }
  if (description) return `Razorpay could not start checkout: ${description}`;
  return "Razorpay could not start checkout.";
}

function publicStatus(statusCode: number | null): number {
  if (statusCode === 401) return 502;
  if (statusCode === 400 || statusCode === 404 || statusCode === 429) return statusCode;
  if (statusCode !== null && statusCode >= 400 && statusCode < 500) return statusCode;
  return 502;
}

/** Log fields plus a client-safe response. Null response means the caller should use its normal error handler. */
export function checkoutFailure(error: unknown, fallback: string): CheckoutFailure {
  const details = razorpayErrorDetails(error);
  if (!details) {
    return { log: { error: fallback }, response: null };
  }
  return {
    log: {
      statusCode: details.statusCode,
      code: details.code,
      description: details.description,
      reason: details.reason,
      field: details.field,
      source: details.source,
      step: details.step,
    },
    response: {
      status: publicStatus(details.statusCode),
      message: publicMessage(details),
    },
  };
}
