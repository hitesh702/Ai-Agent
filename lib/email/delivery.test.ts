/**
 * SMTP delivery without a network connection and without MongoDB.
 * Run: npx tsx --test lib/email/delivery.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import nodemailer from "nodemailer";
import { PUBLIC_INBOX, deliverEmail, supportInbox } from "./notify";
import { sendEmail } from "./resend";
import {
  contactInboxEmail,
  passwordResetEmail,
  paymentConfirmationEmail,
  subscriptionStatusEmail,
  verificationEmail,
  welcomeEmail,
} from "./templates";

const KEYS = [
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_USER",
  "SMTP_PASS",
  "EMAIL_FROM",
  "SUPPORT_INBOX",
  "EMAIL_PROVIDER",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  "EMAIL_REPLY_TO",
] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]])) as Record<
  (typeof KEYS)[number],
  string | undefined
>;

function restoreEnv() {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function applyEnv() {
  process.env.EMAIL_PROVIDER = "smtp";
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM_EMAIL;
  delete process.env.EMAIL_REPLY_TO;
  process.env.SMTP_HOST = "smtp.example.com";
  process.env.SMTP_PORT = "465";
  process.env.SMTP_SECURE = "true";
  process.env.SMTP_USER = "info@smartcall.in";
  process.env.SMTP_PASS = "test-password";
  process.env.EMAIL_FROM = "Smartcall <info@smartcall.in>";
}

type TransportOptions = {
  host?: string;
  port?: number;
  secure?: boolean;
  connectionTimeout?: number;
  greetingTimeout?: number;
  socketTimeout?: number;
  auth?: { user?: string; pass?: string };
};

function installTransport(sendMail?: () => Promise<{ messageId?: string }>) {
  const calls: Array<{ options: TransportOptions; from?: string }> = [];
  const original = nodemailer.createTransport;
  nodemailer.createTransport = ((options: TransportOptions) => {
    const entry: { options: TransportOptions; from?: string } = { options };
    calls.push(entry);
    return {
      sendMail: async (mail: { from?: string }) => {
        entry.from = mail.from;
        return sendMail ? sendMail() : { messageId: "<mocked@example.com>" };
      },
      close() {},
    };
  }) as unknown as typeof nodemailer.createTransport;
  return {
    calls,
    restore() {
      nodemailer.createTransport = original;
    },
  };
}

afterEach(() => {
  restoreEnv();
});

describe("mocked SMTP delivery", () => {
  it("does not open a connection when SMTP settings are missing", async () => {
    for (const key of KEYS) delete process.env[key];
    const transport = installTransport();
    try {
      await assert.rejects(
        () => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }),
        { message: "SMTP email service is not configured" },
      );
      assert.equal(await deliverEmail({ kind: "welcome", to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }), "skipped");
      assert.equal(transport.calls.length, 0);
    } finally {
      transport.restore();
    }
  });

  it("returns skipped when the mocked server rejects the message", async () => {
    applyEnv();
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    const transport = installTransport(async () => {
      const failure = new Error("535 authentication failed for test-password");
      (failure as { code?: string }).code = "EAUTH";
      throw failure;
    });
    try {
      await assert.rejects(
        () => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }),
        { message: "Unable to send email" },
      );
      assert.equal(
        await deliverEmail({ kind: "payment", to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }),
        "skipped",
      );
      assert.equal(JSON.stringify(errors).includes("test-password"), false);
    } finally {
      console.error = original;
      transport.restore();
    }
  });

  it("sends through the mock with timeouts and the public From address", async () => {
    applyEnv();
    const transport = installTransport();
    try {
      const sent = await sendEmail({
        to: "person@example.com",
        subject: "Welcome to Smartcall",
        html: "<p>Hello</p>",
        text: "Hello",
      });
      assert.equal(sent.id, "<mocked@example.com>");
      assert.equal(
        await deliverEmail({
          kind: "welcome",
          to: "person@example.com",
          subject: "Welcome to Smartcall",
          html: "<p>Hello</p>",
        }),
        "sent",
      );
      const options = transport.calls[0]?.options;
      assert.equal(options?.host, "smtp.example.com");
      assert.equal(options?.connectionTimeout, 15000);
      assert.equal(options?.greetingTimeout, 15000);
      assert.equal(options?.socketTimeout, 20000);
      assert.equal(transport.calls[0]?.from, "Smartcall <info@smartcall.in>");
      assert.equal(options?.auth?.user, PUBLIC_INBOX);
      assert.equal(supportInbox(), PUBLIC_INBOX);
    } finally {
      transport.restore();
    }
  });

  it("rejects a bad recipient before creating a connection", async () => {
    applyEnv();
    const transport = installTransport();
    try {
      await assert.rejects(
        () => sendEmail({ to: "not-an-email\nBcc: other@example.com", subject: "Hi", html: "<p>Hi</p>" }),
        { message: "Invalid email input" },
      );
      assert.equal(transport.calls.length, 0);
    } finally {
      transport.restore();
    }
  });

  it("keeps secrets out of the example env and gitignore", () => {
    const root = new URL("../../", import.meta.url);
    const example = readFileSync(new URL(".env.example", root), "utf8");
    const ignore = readFileSync(new URL(".gitignore", root), "utf8");
    assert.equal(example.split("\n").find((line) => line.startsWith("SMTP_PASS=")), "SMTP_PASS=");
    assert.match(example, /Smartcall <info@smartcall\.in>/);
    assert.match(ignore, /^\.env$/m);
    assert.doesNotMatch(example, /sk_live_|smtp:\/\/[^:\s]+:[^@\s]+@/i);
  });
});

describe("product email copy", () => {
  it("covers welcome, verification, reset, payment, subscription, and contact", () => {
    assert.match(welcomeEmail("Asha").subject, /Welcome to Smartcall/);
    assert.match(verificationEmail("Asha", "https://smartcall.in/verify-email?token=abc").text, /24 hours/);
    assert.match(passwordResetEmail("Asha", "https://smartcall.in/reset-password?token=abc").text, /30 minutes/);
    assert.match(paymentConfirmationEmail("Asha", "Growth").text, /not a GST tax invoice/);
    assert.match(paymentConfirmationEmail("Asha", "Growth").text, /GST is not added/);
    assert.match(subscriptionStatusEmail("Asha", "cancelled").text, /cancelled/);
    const contact = contactInboxEmail({
      name: "Asha",
      email: "asha@example.com",
      subject: "Pricing",
      message: "Hello",
    });
    assert.match(contact.subject, /Pricing/);
    assert.equal(JSON.stringify(contact).includes("test-password"), false);
  });
});
