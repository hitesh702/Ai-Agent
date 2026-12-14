/** Safe, user-facing failure from a telephony provider. Never put secrets in `message`. */
export type ProviderFailure = {
  message: string;
  code: string;
  httpStatus: number;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isProviderUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

export class ProviderStartError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly stage: "configuration" | "create_call";
  readonly providerStatus?: number;
  /** Sanitized provider text for server logs. */
  readonly providerMessage: string;

  constructor(
    failure: ProviderFailure,
    options: {
      stage: "configuration" | "create_call";
      providerStatus?: number;
      providerMessage?: string;
    },
  ) {
    super(failure.message);
    this.name = "ProviderStartError";
    this.code = failure.code;
    this.httpStatus = failure.httpStatus;
    this.stage = options.stage;
    this.providerStatus = options.providerStatus;
    this.providerMessage = options.providerMessage ?? "";
  }
}

export function readProviderErrorBody(data: unknown): {
  message: string;
  errorType?: string;
} {
  if (!data || typeof data !== "object") return { message: "" };
  const record = data as Record<string, unknown>;
  const raw = record.message;
  let message = "";
  if (typeof raw === "string") message = raw.trim();
  else if (Array.isArray(raw)) {
    message = raw
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim())
      .join("; ");
  }
  const errorType = typeof record.error === "string" ? record.error.trim() : undefined;
  if (!message && errorType) message = errorType;
  return { message, errorType };
}

/** Strip tokens, emails, and phone-like numbers before a provider string is logged or shown. */
export function sanitizeProviderText(raw: string): string {
  return raw
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "mongodb://[redacted]")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[number]")
    .replace(/\b(?:sk|pk)_[A-Za-z0-9]{8,}\b/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

export function classifyProviderStartFailure(input: {
  httpStatus?: number;
  message?: string;
  errorType?: string;
}): ProviderFailure {
  const raw = `${input.message ?? ""} ${input.errorType ?? ""}`.toLowerCase();

  if (
    input.httpStatus === 401 ||
    input.httpStatus === 403 ||
    /unauthorized|invalid api key|forbidden/.test(raw)
  ) {
    return {
      code: "provider_auth",
      httpStatus: 502,
      message:
        "The voice provider rejected the API key. Check VAPI_API_KEY, then restart the server.",
    };
  }

  if (/phonenumberid must be a uuid|must be a valid uuid/.test(raw)) {
    return {
      code: "invalid_phone_number_id",
      httpStatus: 503,
      message:
        "VAPI_PHONE_NUMBER_ID must be the phone-number UUID from the Vapi dashboard (Phone Numbers). It is not a phone number, assistant id, or API key. Add a phone number in Vapi first, then paste that UUID.",
    };
  }

  if (
    /couldn.?t find phone number|phone number not found|phone number does not exist/.test(raw)
  ) {
    return {
      code: "phone_number_not_found",
      httpStatus: 502,
      message:
        "Vapi could not find that phone number. In the Vapi dashboard, open Phone Numbers, copy the UUID, and set VAPI_PHONE_NUMBER_ID to it.",
    };
  }

  if (
    input.httpStatus === 402 ||
    /credit|insufficient funds|payment required|billing|wallet/.test(raw)
  ) {
    return {
      code: "provider_billing",
      httpStatus: 502,
      message:
        "The Vapi account could not place this call. Check that the account has an active phone number and available calling credits.",
    };
  }

  if (/customer\.number|e\.164|invalid (customer |phone )?number|phone number is invalid/.test(raw)) {
    return {
      code: "invalid_destination",
      httpStatus: 400,
      message:
        "The lead phone number is not valid for an outbound call. Save it as a full number such as +91 followed by 10 digits.",
    };
  }

  if (/assistant/.test(raw) && /invalid|not found|voice|rejected/.test(raw)) {
    return {
      code: "invalid_assistant",
      httpStatus: 502,
      message:
        "Vapi rejected the assistant configuration for this agent. Check the voice ID and try again.",
    };
  }

  const safe = sanitizeProviderText(input.message || "");
  const showDetail = safe.length > 0 && !safe.includes("[redacted]") && !safe.includes("[number]");
  return {
    code: "provider_rejected",
    httpStatus: 502,
    message: showDetail
      ? `The voice provider could not start this call: ${safe}`
      : "The voice provider could not start this call. Please try again.",
  };
}

export function invalidPhoneNumberIdError(): ProviderStartError {
  const failure = classifyProviderStartFailure({
    message: "phoneNumberId must be a UUID",
  });
  return new ProviderStartError(failure, {
    stage: "configuration",
    providerMessage: "phoneNumberId must be a UUID",
  });
}
