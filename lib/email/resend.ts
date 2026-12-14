
import nodemailer from "nodemailer";

type SendEmailInput = {
  to: string;
  subject: string;
  html: string;
  text?: string;
};

/** Reject header injection and addresses the mailer cannot deliver. */
export function isDeliverableAddress(value: string): boolean {
  const address = value.trim();
  if (address.length < 3 || address.length > 254) return false;
  if (/[\r\n]/.test(address) || /\s/.test(address)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
}

function getEmailConfig() {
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

  return { host, port, user, pass, from, secure };
}

export async function sendEmail(input: SendEmailInput) {
  if (!isDeliverableAddress(input.to) || !input.subject.trim() || /[\r\n]/.test(input.subject) || !input.html) {
    throw new Error("Invalid email input");
  }

  const config = getEmailConfig();
  if (!isDeliverableAddress(config.from.replace(/^.*</, "").replace(/>$/, "").trim()) && !isDeliverableAddress(config.from)) {
    throw new Error("Invalid email input");
  }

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
      throw new Error("Email provider returned no message ID");
    }

    return { id: result.messageId };
  } catch (error) {
    console.error("[email] SMTP delivery failed", {
      name: error instanceof Error ? error.name : "Error",
    });

    throw new Error("Unable to send email");
  } finally {
    transporter.close();
  }
}
