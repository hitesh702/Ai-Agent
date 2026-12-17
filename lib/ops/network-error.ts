const ALLOWED_CODES = new Set([
  "ENOTFOUND",
  "ENODATA",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ECONNABORTED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "REDIRECT_REFUSED",
  "DEADLINE",
]);

/** Allowlisted code only. The message, stack, and cause text are never returned. */
export function networkErrorCode(error: unknown): string {
  if (isRedirectRefusal(error)) return "REDIRECT_REFUSED";
  if (error instanceof Error && error.name === "TimeoutError") return "ETIMEDOUT";
  const code = readCode(error, 0);
  return ALLOWED_CODES.has(code) ? code : "unlisted";
}

export function isAllowlistedNetworkCode(code: string): boolean {
  return ALLOWED_CODES.has(code);
}

function readCode(error: unknown, depth: number): string {
  if (depth > 4 || !error || typeof error !== "object") return "";
  if ("code" in error && typeof error.code === "string" && error.code) return error.code;
  if ("cause" in error) {
    const nested = readCode(error.cause, depth + 1);
    if (nested) return nested;
  }
  if ("errors" in error && Array.isArray(error.errors)) {
    for (const item of error.errors) {
      const nested = readCode(item, depth + 1);
      if (ALLOWED_CODES.has(nested)) return nested;
    }
  }
  return "";
}

function isRedirectRefusal(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("redirect mode is set to error");
}
