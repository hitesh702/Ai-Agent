import { isDeliverableAddress } from "@/lib/email/address";
import { EmailDeliveryError, isEmailConfigurationError } from "@/lib/email/errors";
import { selectedEmailProvider } from "@/lib/email/provider";
import { sendViaResend } from "@/lib/email/resend-http";
import { sendViaSmtp } from "@/lib/email/smtp";
import type { SendEmailInput, SendEmailResult } from "@/lib/email/types";

export { isDeliverableAddress } from "@/lib/email/address";
export type { SendEmailInput, SendEmailResult } from "@/lib/email/types";

function assertEmailInput(input: SendEmailInput) {
  if (!isDeliverableAddress(input.to) || !input.subject.trim() || /[\r\n]/.test(input.subject) || !input.html) {
    throw new Error("Invalid email input");
  }
}

/**
 * Sends with the provider selected by EMAIL_PROVIDER.
 * A Resend failure is not retried through SMTP.
 * The returned id is provider acceptance, not inbox delivery.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  if (process.env.SMARTCALL_SMOKE === "1") {
    throw new Error("SMTP email service is not configured");
  }
  assertEmailInput(input);
  const provider = selectedEmailProvider();
  try {
    if (provider === "resend") return await sendViaResend(input);
    return await sendViaSmtp(input);
  } catch (error) {
    if (isEmailConfigurationError(error)) throw error;
    const category = error instanceof EmailDeliveryError ? error.category : "rejected";
    const failedProvider = error instanceof EmailDeliveryError ? error.provider : provider;
    console.error("[email] delivery failed", { provider: failedProvider, category });
    throw new EmailDeliveryError("Unable to send email", category, failedProvider);
  }
}
