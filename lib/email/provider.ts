import { addressFromHeader, isDeliverableAddress } from "@/lib/email/address";
import type { EmailProviderName } from "@/lib/email/errors";

type Env = Record<string, string | undefined>;

/**
 * Blank means the existing Hostinger SMTP path.
 * An explicit `resend` or `smtp` value is required once a deployment chooses a provider.
 * There is no automatic switch to the other provider after a send fails.
 */
export function selectedEmailProvider(env: Env = process.env): EmailProviderName {
  const raw = env.EMAIL_PROVIDER?.trim().toLowerCase() ?? "";
  if (!raw || raw === "smtp") return "smtp";
  if (raw === "resend") return "resend";
  throw new Error("EMAIL_PROVIDER must be smtp or resend");
}

export function emailProviderLabel(env: Env = process.env): EmailProviderName | "invalid" {
  try {
    return selectedEmailProvider(env);
  } catch {
    return "invalid";
  }
}

/**
 * Production boot check for the selected provider.
 * Returns a static message. It does not read or return secret values.
 */
export function productionEmailConfigurationError(env: Env = process.env): string | null {
  let provider: EmailProviderName;
  try {
    provider = selectedEmailProvider(env);
  } catch {
    return "EMAIL_PROVIDER must be smtp or resend in production";
  }

  if (provider === "resend") {
    const key = env.RESEND_API_KEY?.trim() ?? "";
    if (key.length < 32) {
      return "RESEND_API_KEY must be set to at least 32 characters in production";
    }
    const from = env.RESEND_FROM_EMAIL?.trim() ?? "";
    if (!from || !isDeliverableAddress(addressFromHeader(from))) {
      return "RESEND_FROM_EMAIL must be a valid sender address in production";
    }
    const replyTo = env.EMAIL_REPLY_TO?.trim() ?? "";
    if (replyTo && !isDeliverableAddress(replyTo)) {
      return "EMAIL_REPLY_TO must be a valid address in production";
    }
    return null;
  }

  if (!env.SMTP_HOST?.trim() || !env.SMTP_USER?.trim() || !env.SMTP_PASS?.trim() || !env.EMAIL_FROM?.trim()) {
    return "SMTP_HOST, SMTP_USER, SMTP_PASS, and EMAIL_FROM must be set in production";
  }
  const port = Number(env.SMTP_PORT?.trim() || 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return "SMTP_PORT must be an integer from 1 to 65535 in production";
  }
  if (!isDeliverableAddress(addressFromHeader(env.EMAIL_FROM))) {
    return "EMAIL_FROM must be a valid sender address in production";
  }
  return null;
}
