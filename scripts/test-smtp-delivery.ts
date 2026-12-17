/**
 * Sends one SMTP test message through the application mailer.
 * Does not import or connect to a database. Does not read the message back.
 *
 * Run from the project root:
 * npx tsx scripts/test-smtp-delivery.ts recipient@example.com
 */
import "dotenv/config";
import { isDeliverableAddress, sendEmail } from "../lib/email/resend";

process.env.EMAIL_PROVIDER = "smtp";

const SUBJECT = "Smartcall.in — Email Delivery Test";

const TEXT = `Hello,

This is a test email from Smartcall.in.

Our business email service is configured using Hostinger SMTP with secure TLS.

Regards,
Smartcall Team
info@smartcall.in`;

function htmlBody(text: string): string {
  return text
    .split(/\n\n/)
    .map((block) => {
      const safe = block
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("\n", "<br>");
      return `<p>${safe}</p>`;
    })
    .join("");
}

async function main() {
  const recipients = process.argv.slice(2);
  if (recipients.length !== 1) {
    console.error("Provide exactly one recipient address.");
    process.exitCode = 1;
    return;
  }

  const to = recipients[0]?.trim() ?? "";
  if (!isDeliverableAddress(to)) {
    console.error("Recipient address is not valid.");
    process.exitCode = 1;
    return;
  }

  console.log(`Recipient: ${to}`);

  try {
    const result = await sendEmail({
      to,
      subject: SUBJECT,
      text: TEXT,
      html: htmlBody(TEXT),
    });
    console.log("Email Sent: YES");
    console.log("SMTP Accepted: YES");
    console.log(`Message ID: ${result.id}`);
  } catch {
    console.log("Email Sent: NO");
    console.log("SMTP Accepted: NO");
    process.exitCode = 1;
  }
}

main();
