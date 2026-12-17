import nodemailer from "nodemailer";
import { addressFromHeader, isDeliverableAddress } from "@/lib/email/address";
import { EmailDeliveryError, type EmailFailureCategory } from "@/lib/email/errors";
import type { SendEmailInput, SendEmailResult } from "@/lib/email/types";

function smtpConfig() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.EMAIL_FROM;
  const secure = process.env.SMTP_SECURE !== "false";

  if (!host || !user || !pass || !from) {
    throw new Error("SMTP email service is not configured");
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid SMTP port configuration");
  }

  if (!isDeliverableAddress(addressFromHeader(from))) {
    throw new Error("Invalid email input");
  }

  return { host, port, user, pass, from, secure };
}

function smtpCategory(error: unknown): EmailFailureCategory {
  if (!error || typeof error !== "object") return "rejected";
  const code = "code" in error ? String(error.code) : "";
  const responseCode = "responseCode" in error ? Number(error.responseCode) : Number.NaN;
  if (code === "EAUTH" || responseCode === 530 || responseCode === 534 || responseCode === 535) {
    return "authentication";
  }
  if (code === "ETIMEDOUT" || code === "ESOCKET") return "timeout";
  if (code === "ECONNECTION" || code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ECONNRESET") {
    return "network";
  }
  return "rejected";
}

/** One SMTP attempt. SMTP has no idempotency key, so this path is not retried. */
export async function sendViaSmtp(input: SendEmailInput): Promise<SendEmailResult> {
  const config = smtpConfig();
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.pass,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });

  try {
    const result = await transporter.sendMail({
      from: config.from,
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
    });

    if (!result.messageId) {
      throw new EmailDeliveryError("Email provider returned no message ID", "rejected", "smtp");
    }

    return { id: result.messageId, provider: "smtp", accepted: true };
  } catch (error) {
    if (error instanceof EmailDeliveryError) throw error;
    throw new EmailDeliveryError("Unable to send email", smtpCategory(error), "smtp");
  } finally {
    transporter.close();
  }
}
