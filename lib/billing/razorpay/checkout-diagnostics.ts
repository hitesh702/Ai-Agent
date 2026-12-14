/**
 * Safe checkout diagnostics. Provider keys, authorization headers, and connection
 * strings are stripped before anything is logged.
 */
import { razorpayErrorDetails } from "@/lib/billing/razorpay/errors";
import { securityLog } from "@/lib/security/log";

export type CheckoutStage = "plan_config" | "provider_create" | "recovery" | "persist";

export type CheckoutFailureKind =
  | "authentication"
  | "invalid_plan"
  | "invalid_payload"
  | "network"
  | "persistence"
  | "uncertain_recovery"
  | "provider_unavailable";

export type CheckoutDiagnosis = {
  kind: CheckoutFailureKind;
  statusCode: number | null;
  code: string | null;
  description: string | null;
  uncertain: boolean;
};

export type AttemptLookup =
  | { status: "found"; subscriptionId: string; customerId: string | null }
  | { status: "absent" }
  | { status: "inconclusive" };

const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNABORTED",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
]);

const PLAN_NOT_FOUND = /id provided is invalid|could not be found|does not exist|no such plan|plan is not configured/i;
const NETWORK_MESSAGE = /socket hang up|fetch failed|network|timed out|timeout|econnreset|enotfound/i;

export function sanitizeCheckoutText(value: string): string {
  return value
    .replace(/rzp_(?:test|live)_[A-Za-z0-9]+/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "mongodb://[redacted]")
    .replace(/\b(?:key_secret|api[_-]?key|secret|password|authorization)\b\s*[:=]\s*\S+/gi, "[redacted]")
    .trim()
    .slice(0, 300);
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && NETWORK_CODES.has(code)) return code;
  if (typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code)) return code;
  if (typeof code === "number" && Number.isInteger(code)) return String(code);
  return null;
}

function errorMessage(error: unknown): string | null {
  if (error instanceof Error) {
    const cleaned = sanitizeCheckoutText(error.message);
    return cleaned || null;
  }
  return null;
}

function isNetworkFailure(error: unknown, description: string | null): boolean {
  const code = errorCode(error);
  if (code && NETWORK_CODES.has(code)) return true;
  return description !== null && NETWORK_MESSAGE.test(description);
}

/**
 * Classify a provider or local failure before it is replaced with a generic ApiError.
 * Missing HTTP status is uncertain only for transport failures and unknown provider throws.
 * Configuration errors (ApiError) are not uncertain.
 */
export function diagnoseCheckoutError(error: unknown): CheckoutDiagnosis {
  if (error instanceof Error && error.name === "ApiError") {
    const message = errorMessage(error);
    return {
      kind: PLAN_NOT_FOUND.test(message ?? "") ? "invalid_plan" : "invalid_payload",
      statusCode: null,
      code: null,
      description: message,
      uncertain: false,
    };
  }

  const details = razorpayErrorDetails(error);
  const statusCode = details?.statusCode ?? null;
  const description = details?.description ?? errorMessage(error);
  const code = details?.code ?? errorCode(error);

  if (statusCode === 401) {
    return { kind: "authentication", statusCode, code, description, uncertain: false };
  }
  if (statusCode !== null && statusCode >= 400 && statusCode < 500) {
    const invalidPlan = PLAN_NOT_FOUND.test(description ?? "") || details?.field === "plan_id";
    return {
      kind: invalidPlan ? "invalid_plan" : "invalid_payload",
      statusCode,
      code,
      description,
      uncertain: false,
    };
  }
  if (statusCode !== null && statusCode >= 500) {
    return { kind: "provider_unavailable", statusCode, code, description, uncertain: true };
  }
  if (isNetworkFailure(error, description)) {
    return { kind: "network", statusCode, code, description, uncertain: true };
  }
  return {
    kind: "provider_unavailable",
    statusCode,
    code,
    description,
    uncertain: true,
  };
}

/** Local write failed after a provider id was stored. The message is not logged. */
export function diagnosePersistenceError(error: unknown): CheckoutDiagnosis {
  const code = errorCode(error);
  const name = error instanceof Error ? error.name : "Error";
  return {
    kind: "persistence",
    statusCode: null,
    code,
    description: sanitizeCheckoutText(name),
    uncertain: false,
  };
}

export function recoveryDiagnosis(lookup: AttemptLookup): CheckoutDiagnosis {
  if (lookup.status === "absent") {
    return {
      kind: "uncertain_recovery",
      statusCode: null,
      code: "attempt_absent",
      description: "No remote subscription matches this checkout attempt.",
      uncertain: false,
    };
  }
  return {
    kind: "uncertain_recovery",
    statusCode: null,
    code: "attempt_unconfirmed",
    description: "Checkout recovery could not confirm whether a remote subscription exists.",
    uncertain: true,
  };
}

/**
 * Reuse a found subscription. Create only when the search finished and the attempt
 * is absent. An incomplete search waits, so a second subscription is not created.
 */
export function decideAttemptRecovery(lookup: AttemptLookup): "reuse" | "create" | "wait" {
  if (lookup.status === "found") return "reuse";
  if (lookup.status === "absent") return "create";
  return "wait";
}

export function logCheckoutDiagnosis(
  stage: CheckoutStage,
  diagnosis: CheckoutDiagnosis,
  level: "error" | "warn" = "error",
): void {
  securityLog(level, "provider.error", {
    action: "checkout",
    stage,
    kind: diagnosis.kind,
    statusCode: diagnosis.statusCode,
    code: diagnosis.code,
    description: diagnosis.description,
    uncertain: diagnosis.uncertain,
  });
}
