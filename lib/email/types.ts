import type { EmailProviderName } from "@/lib/email/errors";

export type SendEmailInput = {
  to: string;
  subject: string;
  html: string;
  text?: string;
};

/**
 * Provider acceptance only. `accepted: true` means the provider took the
 * message. It does not mean the recipient inbox delivered it.
 */
export type SendEmailResult = {
  id: string;
  provider: EmailProviderName;
  accepted: true;
};
