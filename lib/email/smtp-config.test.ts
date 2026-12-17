import "@/lib/testing/require-launcher";
/**
 * SMTP configuration used by Nodemailer. No message is sent to a real server.
 * Run with npm run test:integration
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, describe, it } from "node:test";
import nodemailer from "nodemailer";
import { PASSWORD_RESET_SENT, requestPasswordReset, resetPasswordWithToken } from "@/lib/auth/password-reset";
import { prisma } from "@/lib/db";
import { sendEmail } from "@/lib/email/resend";

const ROOT = new URL("../../", import.meta.url);
const run = `smtp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const SMTP_KEYS = [
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_USER",
  "SMTP_PASS",
  "EMAIL_FROM",
  "EMAIL_PROVIDER",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  "EMAIL_REPLY_TO",
] as const;

const saved = Object.fromEntries(SMTP_KEYS.map((key) => [key, process.env[key]])) as Record<
  (typeof SMTP_KEYS)[number],
  string | undefined
>;
const savedAppUrl = process.env.APP_URL;

type SentMail = {
  from?: string;
  to?: string;
  subject?: string;
  html?: string;
  text?: string;
};

type TransportOptions = {
  host?: string;
  port?: number;
  secure?: boolean;
  auth?: { user?: string; pass?: string };
};

function restoreEnv() {
  for (const key of SMTP_KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (savedAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = savedAppUrl;
}

function clearSmtpEnv() {
  for (const key of SMTP_KEYS) delete process.env[key];
}

function applySmtpEnv(overrides: Partial<Record<(typeof SMTP_KEYS)[number], string>> = {}) {
  clearSmtpEnv();
  process.env.EMAIL_PROVIDER = "smtp";
  process.env.SMTP_HOST = overrides.SMTP_HOST ?? "smtp.example.com";
  process.env.SMTP_USER = overrides.SMTP_USER ?? "mailer";
  process.env.SMTP_PASS = overrides.SMTP_PASS ?? "test-password";
  process.env.EMAIL_FROM = overrides.EMAIL_FROM ?? "CallAI <noreply@example.com>";
  if (overrides.SMTP_PORT !== undefined) process.env.SMTP_PORT = overrides.SMTP_PORT;
  if (overrides.SMTP_SECURE !== undefined) process.env.SMTP_SECURE = overrides.SMTP_SECURE;
}

function asMailTransport(
  factory: (options: TransportOptions) => {
    sendMail: (mail: SentMail) => Promise<{ messageId?: string }>;
    close: () => void;
  },
): typeof nodemailer.createTransport {
  // The test double only implements sendMail and close. Nodemailer's Mail class
  // has many more fields, so the mock is converted through unknown.
  return factory as unknown as typeof nodemailer.createTransport;
}

function installTransport(sendMail?: (mail: SentMail) => Promise<{ messageId?: string }>) {
  const calls: { options: TransportOptions; mail?: SentMail }[] = [];
  const original = nodemailer.createTransport;
  nodemailer.createTransport = asMailTransport((options) => {
    const entry: { options: TransportOptions; mail?: SentMail } = { options };
    calls.push(entry);
    return {
      sendMail: async (mail: SentMail) => {
        entry.mail = mail;
        if (sendMail) return sendMail(mail);
        return { messageId: "<smtp-test@example.com>" };
      },
      close() {},
    };
  });
  return {
    calls,
    restore() {
      nodemailer.createTransport = original;
    },
  };
}

after(async () => {
  restoreEnv();
  await prisma.rateLimit.deleteMany({ where: { key: { contains: run } } });
  await prisma.user.deleteMany({ where: { email: { contains: run } } });
  await prisma.$disconnect();
});

describe("SMTP environment", () => {
  it("documents the variables Nodemailer and Resend actually read", () => {
    const smtpSource = readFileSync(new URL("./smtp.ts", import.meta.url), "utf8");
    const resendSource = readFileSync(new URL("./resend-http.ts", import.meta.url), "utf8");
    const example = readFileSync(new URL(".env.example", ROOT), "utf8");

    for (const name of ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS", "EMAIL_FROM"]) {
      assert.match(smtpSource, new RegExp(`process\\.env\\.${name}\\b`));
      assert.match(example, new RegExp(`^${name}=`, "m"));
    }

    assert.match(resendSource, /process\.env\.RESEND_API_KEY\b/);
    assert.match(resendSource, /process\.env\.RESEND_FROM_EMAIL\b/);
    assert.match(resendSource, /https:\/\/api\.resend\.com\/emails/);
    assert.match(example, /^RESEND_API_KEY=$/m);
    assert.match(example, /^RESEND_FROM_EMAIL=noreply@mail\.smartcall\.in$/m);
    assert.match(example, /^EMAIL_PROVIDER=$/m);
    assert.match(example, /^RESEND_TEST_EMAIL=$/m);
    assert.doesNotMatch(smtpSource, /RESEND_API_KEY|resend\.com/);
    assert.doesNotMatch(example, /sk_live_|smtp:\/\/[^:\s]+:[^@\s]+@/i);

    const passwordLine = example.split("\n").find((line) => line.startsWith("SMTP_PASS="));
    assert.equal(passwordLine, "SMTP_PASS=");
    const keyLine = example.split("\n").find((line) => line.startsWith("RESEND_API_KEY="));
    assert.equal(keyLine, "RESEND_API_KEY=");
  });

  it("requires host, username, password, and sender, and does not open a connection", async () => {
    const transport = installTransport();
    try {
      for (const missing of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "EMAIL_FROM"] as const) {
        applySmtpEnv();
        delete process.env[missing];
        await assert.rejects(() => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }), {
          message: "SMTP email service is not configured",
        });
      }
      assert.equal(transport.calls.length, 0);
    } finally {
      transport.restore();
      restoreEnv();
    }
  });

  it("uses port 465 and implicit TLS unless SMTP_SECURE is exactly false", async () => {
    const transport = installTransport();
    try {
      applySmtpEnv();
      await sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>", text: "Hi" });

      applySmtpEnv({ SMTP_SECURE: "true" });
      await sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" });

      applySmtpEnv({ SMTP_PORT: "587", SMTP_SECURE: "false" });
      await sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" });

      applySmtpEnv({ SMTP_SECURE: "FALSE" });
      await sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" });

      assert.deepEqual(
        transport.calls.map((call) => ({
          host: call.options.host,
          port: call.options.port,
          secure: call.options.secure,
          user: call.options.auth?.user,
        })),
        [
          { host: "smtp.example.com", port: 465, secure: true, user: "mailer" },
          { host: "smtp.example.com", port: 465, secure: true, user: "mailer" },
          { host: "smtp.example.com", port: 587, secure: false, user: "mailer" },
          { host: "smtp.example.com", port: 465, secure: true, user: "mailer" },
        ],
      );
      assert.equal(transport.calls[0]?.options.auth?.pass, "test-password");
      assert.equal(transport.calls[0]?.mail?.from, "CallAI <noreply@example.com>");
      assert.equal(transport.calls[0]?.mail?.to, "person@example.com");
    } finally {
      transport.restore();
      restoreEnv();
    }
  });

  it("passes a display name only when it is part of EMAIL_FROM", async () => {
    const transport = installTransport();
    try {
      applySmtpEnv({ EMAIL_FROM: "noreply@example.com" });
      await sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" });
      assert.equal(transport.calls[0]?.mail?.from, "noreply@example.com");
    } finally {
      transport.restore();
      restoreEnv();
    }
  });

  it("rejects a port outside 1-65535 before connecting", async () => {
    const transport = installTransport();
    try {
      for (const port of ["0", "65536", "abc", "465.5"]) {
        applySmtpEnv({ SMTP_PORT: port });
        await assert.rejects(() => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }), {
          message: "Invalid SMTP port configuration",
        });
      }
      assert.equal(transport.calls.length, 0);
    } finally {
      transport.restore();
      restoreEnv();
    }
  });

  it("hides provider failures and does not include the SMTP password", async () => {
    const transport = installTransport(async () => {
      throw new Error("535 authentication failed for test-password at smtp.example.com");
    });
    try {
      applySmtpEnv();
      await assert.rejects(() => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }), {
        message: "Unable to send email",
      });

      nodemailer.createTransport = asMailTransport(() => ({
        sendMail: async () => ({ messageId: "" }),
        close() {},
      }));
      await assert.rejects(() => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }), {
        message: "Unable to send email",
      });
    } finally {
      transport.restore();
      restoreEnv();
    }
  });
});

describe("password reset mail", () => {
  it("discards the reset token when SMTP is not configured and still returns the public message", async () => {
    process.env.APP_URL = "https://app.example.com";
    const email = `forgot-${run}@example.com`;
    await prisma.user.create({
      data: {
        name: "Mail",
        email,
        passwordHash: "hash",
      },
    });

    clearSmtpEnv();
    const result = await requestPasswordReset({ email, ip: null });
    assert.equal(result.message, PASSWORD_RESET_SENT);

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.equal(user.passwordResetTokenHash, null);
    assert.equal(user.passwordResetExpiresAt, null);
    restoreEnv();
  });

  it("builds the reset link from APP_URL and the configured From address", async () => {
    process.env.APP_URL = "https://app.example.com";
    applySmtpEnv({ EMAIL_FROM: "CallAI <noreply@example.com>" });
    const transport = installTransport();
    const email = `link-${run}@example.com`;
    try {
      await prisma.user.create({
        data: {
          name: "Mail <script>",
          email,
          passwordHash: "hash",
        },
      });

      const result = await requestPasswordReset({ email, ip: null });
      assert.equal(result.message, PASSWORD_RESET_SENT);
      const mail = transport.calls[0]?.mail;
      assert.equal(mail?.from, "CallAI <noreply@example.com>");
      assert.equal(mail?.to, email);
      assert.equal(mail?.subject, "Reset your Smartcall password");
      assert.match(mail?.text ?? "", /https:\/\/app\.example\.com\/reset-password\?token=[a-f0-9]{64}/);
      assert.match(mail?.html ?? "", /Mail &lt;script&gt;/);
      assert.doesNotMatch(mail?.html ?? "", /<script>/);

      const token = mail?.text?.match(/token=([a-f0-9]{64})/)?.[1];
      assert.ok(token);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      assert.equal(user.passwordResetTokenHash, createHash("sha256").update(token).digest("hex"));
    } finally {
      transport.restore();
      restoreEnv();
    }
  });

  it("changes the password without sending mail", async () => {
    clearSmtpEnv();
    const transport = installTransport();
    const token = `reset-${run}`;
    const email = `reset-${run}@example.com`;
    try {
      await prisma.user.create({
        data: {
          name: "Reset",
          email,
          passwordHash: "old-hash",
          passwordResetTokenHash: createHash("sha256").update(token).digest("hex"),
          passwordResetExpiresAt: new Date(Date.now() + 60_000),
        },
      });

      await resetPasswordWithToken({ token, password: "replacement-pass", ip: null });
      assert.equal(transport.calls.length, 0);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      assert.equal(user.passwordResetTokenHash, null);
      assert.notEqual(user.passwordHash, "old-hash");
    } finally {
      transport.restore();
      restoreEnv();
    }
  });
});
