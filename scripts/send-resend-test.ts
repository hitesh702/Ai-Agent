/**
 * Sends exactly one Resend test message. Does not write to a database.
 *
 * This script does nothing unless both flags are present:
 *   npx tsx scripts/send-resend-test.ts --to recipient@example.com --confirm send-one
 *
 * EMAIL_PROVIDER must be resend. The API key is never printed.
 * Acceptance means Resend accepted the message. It does not confirm inbox delivery.
 */
import "dotenv/config";
import { EmailDeliveryError, isEmailConfigurationError } from "../lib/email/errors";
import { isDeliverableAddress, sendEmail } from "../lib/email/resend";

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) return undefined;
  return value;
}

async function main() {
  const to = flag("--to")?.trim() ?? "";
  const confirm = flag("--confirm");
  if (confirm !== "send-one" || !isDeliverableAddress(to)) {
    console.error("Refusing to send. Re-run with --to <recipient> --confirm send-one");
    process.exitCode = 1;
    return;
  }
  if ((process.env.EMAIL_PROVIDER?.trim().toLowerCase() ?? "") !== "resend") {
    console.error("EMAIL_PROVIDER must be resend. No message was sent.");
    process.exitCode = 1;
    return;
  }

  try {
    const result = await sendEmail({
      to,
      subject: "Smartcall email delivery test",
      text: "This is one Smartcall test message sent through Resend.",
      html: "<p>This is one Smartcall test message sent through Resend.</p>",
    });
    console.log("Provider: resend");
    console.log("Accepted: yes");
    console.log(`Message ID: ${result.id}`);
    console.log("Inbox delivery: not confirmed");
  } catch (error) {
    console.log("Provider: resend");
    console.log("Accepted: no");
    const category = error instanceof EmailDeliveryError
      ? error.category
      : isEmailConfigurationError(error)
        ? "configuration"
        : "rejected";
    console.log(`Category: ${category}`);
    process.exitCode = 1;
  }
}

main();
