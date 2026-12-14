/**
 * Standalone SMTP check. Verifies TCP, implicit TLS, and authentication.
 * Does not send mail and does not import or connect to a database.
 *
 * Run from the project root: npx tsx scripts/verify-smtp.ts
 */
import "dotenv/config";
import nodemailer from "nodemailer";

function isAuthFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String(error.code) : "";
  const responseCode = "responseCode" in error ? Number(error.responseCode) : Number.NaN;
  return code === "EAUTH" || responseCode === 530 || responseCode === 534 || responseCode === 535;
}

async function main() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.EMAIL_FROM;
  const secure = process.env.SMTP_SECURE !== "false";

  if (!host || !user || !pass || !from) {
    console.error("SMTP email service is not configured");
    process.exitCode = 1;
    return;
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("Invalid SMTP port configuration");
    process.exitCode = 1;
    return;
  }

  console.log(`SMTP Host: ${host}`);
  console.log(`SMTP Port: ${port}`);
  console.log(`Secure TLS: ${secure}`);

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: {
      user,
      pass,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });

  try {
    await transporter.verify();
    console.log("SMTP Connection: SUCCESS");
    console.log("SMTP Authentication: SUCCESS");
    console.log("Email Sent: NO");
  } catch (error: unknown) {
    if (isAuthFailure(error)) {
      console.log("SMTP Connection: SUCCESS");
      console.log("SMTP Authentication: FAILED");
    } else {
      console.log("SMTP Connection: FAILED");
      console.log("SMTP Authentication: NOT ATTEMPTED");
    }
    console.log("Email Sent: NO");
    process.exitCode = 1;
  } finally {
    transporter.close();
  }
}

main();
