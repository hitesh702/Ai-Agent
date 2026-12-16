import { sendEmail } from "@/lib/email/resend";
import { noteOperationalSignal } from "@/lib/ops/signals";
import { securityLog } from "@/lib/security/log";

/** Public mailbox named on the site. The SMTP From header is EMAIL_FROM, which should be this mailbox. */
export const PUBLIC_INBOX = "info@smartcall.in";

export function supportInbox(): string {
  const configured = process.env.SUPPORT_INBOX?.trim();
  return configured || PUBLIC_INBOX;
}

/** Product mail must not fail the user action when SMTP is not configured. */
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
      error: error instanceof Error ? error.name : "error",
    });
    await noteOperationalSignal("smtp");
    return "skipped";
  }
}
