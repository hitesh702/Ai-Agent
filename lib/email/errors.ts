export const EMAIL_FAILURE_CATEGORIES = [
  "configuration",
  "authentication",
  "rate_limit",
  "network",
  "timeout",
  "rejected",
  "unavailable",
] as const;

export type EmailFailureCategory = (typeof EMAIL_FAILURE_CATEGORIES)[number];
export type EmailProviderName = "smtp" | "resend";

const CONFIGURATION_MESSAGES = new Set([
  "SMTP email service is not configured",
  "Invalid SMTP port configuration",
  "Resend email service is not configured",
  "EMAIL_PROVIDER must be smtp or resend",
  "Invalid email input",
  "EMAIL_REPLY_TO is not a valid address",
]);

export class EmailDeliveryError extends Error {
  readonly category: EmailFailureCategory;
  readonly provider: EmailProviderName;

  constructor(message: string, category: EmailFailureCategory, provider: EmailProviderName) {
    super(message);
    this.name = "EmailDeliveryError";
    this.category = category;
    this.provider = provider;
  }
}

export function isEmailConfigurationError(error: unknown): boolean {
  return error instanceof Error && CONFIGURATION_MESSAGES.has(error.message);
}

export function emailFailureCategory(error: unknown): EmailFailureCategory {
  if (error instanceof EmailDeliveryError) return error.category;
  if (isEmailConfigurationError(error)) return "configuration";
  return "rejected";
}
