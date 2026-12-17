/**
 * Sends exactly one Telegram test alert. Does not write to a database.
 *
 * This script does nothing unless confirmation is present:
 *   npx tsx scripts/send-telegram-test.ts --confirm send-one
 *
 * TELEGRAM_ALERTS_ENABLED must be true. The bot token and chat id are never printed.
 */
import "dotenv/config";
import { buildTelegramAlertText, postTelegramMessage, telegramAlertsEnabled } from "../lib/ops/telegram";

function confirmed(): boolean {
  const index = process.argv.indexOf("--confirm");
  return index >= 0 && process.argv[index + 1] === "send-one";
}

async function main() {
  if (!confirmed()) {
    console.error("Refusing to send. Re-run with --confirm send-one");
    process.exitCode = 1;
    return;
  }
  if (!telegramAlertsEnabled()) {
    console.error("TELEGRAM_ALERTS_ENABLED must be true. No message was sent.");
    process.exitCode = 1;
    return;
  }

  const text = buildTelegramAlertText({
    severity: "info",
    service: "Telegram test",
    count: 0,
    action: "No action. This is one synthetic test notification, not a production incident.",
    now: new Date(),
    environment: "production",
    website: "https://smartcall.in",
  });

  const result = await postTelegramMessage(text);
  console.log("Provider: telegram");
  if (result.ok) {
    console.log("Accepted: yes");
    if (result.messageId !== null) console.log(`Message ID: ${result.messageId}`);
    return;
  }
  console.log("Accepted: no");
  console.log(`Category: ${result.category}`);
  process.exitCode = 1;
}

main();
