import { emailFailureCategory } from "@/lib/email/errors";
import { emailProviderLabel } from "@/lib/email/provider";
import { sendEmail } from "@/lib/email/resend";
import { noteOperationalSignal } from "@/lib/ops/signals";
import { securityLog } from "@/lib/security/log";

/** Public mailbox named on the site. The SMTP From header is EMAIL_FROM, which should be this mailbox. */
export const PUBLIC_INBOX = "info@smartcall.in";

export function supportInbox(): string {
  const configured = process.env.SUPPORT_INBOX?.trim();
  return configured || PUBLIC_INBOX;
}

/**
 * Product mail must not fail the user action when email is not configured.
 * The `smtp` operational counter also records Resend failures so existing alerts stay valid.
 * The log stores the provider and a category, never the message body or a secret.
 */
export async function deliverEmail(input: {
  kind: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
}): Promise<"sent" | "skipped"> {
  try {
    await sendEmail({
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
    });
    return "sent";
  } catch (error) {
    securityLog("warn", "email.failed", {
      kind: input.kind,
      provider: emailProviderLabel(),
      category: emailFailureCategory(error),
    });
    await noteOperationalSignal("smtp");
    return "skipped";
  }
}
