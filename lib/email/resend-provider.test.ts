/**
 * Resend and provider selection without a network connection and without MongoDB.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import nodemailer from "nodemailer";
import { EmailDeliveryError } from "@/lib/email/errors";
import { productionEmailConfigurationError } from "@/lib/email/provider";
import { sendEmail } from "@/lib/email/resend";
import { deliverEmail } from "@/lib/email/notify";
import { passwordResetEmail, verificationEmail, welcomeEmail } from "@/lib/email/templates";
import { register } from "../../instrumentation";

const KEYS = [
  "EMAIL_PROVIDER",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  "EMAIL_REPLY_TO",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_USER",
  "SMTP_PASS",
  "EMAIL_FROM",
  "NODE_ENV",
  "NEXT_RUNTIME",
  "NEXT_PHASE",
  "RAZORPAY_DIAGNOSTICS",
  "RAZORPAY_ENV",
  "RAZORPAY_KEY_ID",
  "AUTH_SECRET",
  "SUPPRESSION_HMAC_SECRET",
  "VAPI_WEBHOOK_SECRET",
  "CRON_SECRET",
  "OPS_MONITORING_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "RAZORPAY_KEY_SECRET",
  "APP_URL",
  "MONGODB_URI",
] as const;

const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]])) as Record<
  (typeof KEYS)[number],
  string | undefined
>;
const savedFetch = globalThis.fetch;

const env = process.env as Record<string, string | undefined>;

function restoreEnv() {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  globalThis.fetch = savedFetch;
}

function useResend() {
  process.env.EMAIL_PROVIDER = "resend";
  process.env.RESEND_API_KEY = "r".repeat(32);
  process.env.RESEND_FROM_EMAIL = "noreply@mail.smartcall.in";
  process.env.EMAIL_REPLY_TO = "info@smartcall.in";
  delete process.env.SMTP_HOST;
}

type Captured = { url: string; init: RequestInit; key: string | null };

function installFetch(handler: (call: Captured, attempt: number) => Promise<Response> | Response) {
  const calls: Captured[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call = { url: String(url), init: init ?? {}, key: headers.get("Idempotency-Key") };
    calls.push(call);
    return handler(call, calls.length);
  }) as typeof fetch;
  return calls;
}

function jsonResponse(status: number, body: unknown, headers?: HeadersInit) {
  return new Response(JSON.stringify(body), { status, headers });
}

afterEach(() => {
  restoreEnv();
});

describe("email provider selection", { concurrency: false }, () => {
describe("Resend HTTPS provider", () => {
  it("accepts a message and reports provider acceptance, not inbox delivery", async () => {
    useResend();
    const calls = installFetch(() => jsonResponse(200, { id: "email_accepted" }));
    const welcome = welcomeEmail("Asha");
    const sent = await sendEmail({ to: "person@example.com", ...welcome });
    assert.equal(sent.accepted, true);
    assert.equal(sent.provider, "resend");
    assert.equal(sent.id, "email_accepted");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, "https://api.resend.com/emails");
    const headers = new Headers(calls[0]?.init.headers);
    assert.equal(headers.get("Authorization"), `Bearer ${"r".repeat(32)}`);
    assert.equal(headers.get("Idempotency-Key"), calls[0]?.key);
    const body = JSON.parse(String(calls[0]?.init.body)) as {
      from: string;
      to: string[];
      subject: string;
      html: string;
      text: string;
      reply_to: string;
    };
    assert.equal(body.from, "Smartcall <noreply@mail.smartcall.in>");
    assert.deepEqual(body.to, ["person@example.com"]);
    assert.equal(body.subject, welcome.subject);
    assert.equal(body.html, welcome.html);
    assert.equal(body.text, welcome.text);
    assert.equal(body.reply_to, "info@smartcall.in");
    assert.equal(calls[0]?.init.signal instanceof AbortSignal, true);
  });

  it("sends verification and password reset templates without changing the links", async () => {
    useResend();
    const calls = installFetch(() => jsonResponse(200, { id: "email_template" }));
    const verify = verificationEmail("Asha", "https://smartcall.in/verify-email?token=abc");
    const reset = passwordResetEmail("Asha", "https://smartcall.in/reset-password?token=abc");
    await sendEmail({ to: "person@example.com", ...verify });
    await sendEmail({ to: "person@example.com", ...reset });
    const bodies = calls.map((call) => JSON.parse(String(call.init.body)) as { subject: string; html: string; text: string });
    assert.equal(bodies[0]?.subject, "Verify your Smartcall email");
    assert.match(bodies[0]?.html ?? "", /https:\/\/smartcall\.in\/verify-email\?token=abc/);
    assert.match(bodies[0]?.text ?? "", /24 hours/);
    assert.equal(bodies[1]?.subject, "Reset your Smartcall password");
    assert.match(bodies[1]?.text ?? "", /30 minutes/);
    assert.equal(calls[0]?.key === calls[1]?.key, false);
  });

  it("rejects a missing or short Resend configuration before any request", async () => {
    process.env.EMAIL_PROVIDER = "resend";
    delete process.env.RESEND_API_KEY;
    process.env.RESEND_FROM_EMAIL = "noreply@mail.smartcall.in";
    const calls = installFetch(() => jsonResponse(200, { id: "should-not-send" }));
    await assert.rejects(
      () => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }),
      { message: "Resend email service is not configured" },
    );
    process.env.RESEND_API_KEY = "short-key";
    await assert.rejects(
      () => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }),
      { message: "Resend email service is not configured" },
    );
    process.env.RESEND_API_KEY = "r".repeat(32);
    process.env.RESEND_FROM_EMAIL = "not-an-email";
    await assert.rejects(
      () => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }),
      { message: "Resend email service is not configured" },
    );
    process.env.RESEND_FROM_EMAIL = "noreply@mail.smartcall.in";
    process.env.EMAIL_REPLY_TO = "bad address";
    await assert.rejects(
      () => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }),
      { message: "EMAIL_REPLY_TO is not a valid address" },
    );
    assert.equal(calls.length, 0);
  });

  it("keeps SMTP when selected, including when a Resend key is also present", async () => {
    process.env.EMAIL_PROVIDER = "smtp";
    process.env.RESEND_API_KEY = "r".repeat(32);
    process.env.RESEND_FROM_EMAIL = "noreply@mail.smartcall.in";
    process.env.SMTP_HOST = "smtp.example.com";
    process.env.SMTP_PORT = "465";
    process.env.SMTP_USER = "info@smartcall.in";
    process.env.SMTP_PASS = "test-password";
    process.env.EMAIL_FROM = "Smartcall <info@smartcall.in>";
    const calls = installFetch(() => {
      throw new Error("Resend was called");
    });
    const original = nodemailer.createTransport;
    let usedHost = "";
    nodemailer.createTransport = ((options: { host?: string }) => {
      usedHost = options.host ?? "";
      return {
        sendMail: async () => ({ messageId: "<smtp@example.com>" }),
        close() {},
      };
    }) as unknown as typeof nodemailer.createTransport;
    try {
      const sent = await sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>", text: "Hi" });
      assert.equal(sent.provider, "smtp");
      assert.equal(sent.id, "<smtp@example.com>");
      assert.equal(usedHost, "smtp.example.com");
      assert.equal(calls.length, 0);
    } finally {
      nodemailer.createTransport = original;
    }
  });

  it("uses SMTP when EMAIL_PROVIDER is unset", async () => {
    delete process.env.EMAIL_PROVIDER;
    process.env.SMTP_HOST = "smtp.example.com";
    process.env.SMTP_USER = "info@smartcall.in";
    process.env.SMTP_PASS = "test-password";
    process.env.EMAIL_FROM = "Smartcall <info@smartcall.in>";
    const original = nodemailer.createTransport;
    let called = false;
    nodemailer.createTransport = (() => {
      called = true;
      return { sendMail: async () => ({ messageId: "<legacy@example.com>" }), close() {} };
    }) as unknown as typeof nodemailer.createTransport;
    try {
      const sent = await sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" });
      assert.equal(sent.provider, "smtp");
      assert.equal(called, true);
    } finally {
      nodemailer.createTransport = original;
    }
  });

  it("classifies an invalid API key and does not retry or fall back to SMTP", async () => {
    useResend();
    process.env.SMTP_HOST = "smtp.example.com";
    process.env.SMTP_USER = "info@smartcall.in";
    process.env.SMTP_PASS = "test-password";
    process.env.EMAIL_FROM = "Smartcall <info@smartcall.in>";
    const calls = installFetch(() =>
      jsonResponse(401, { message: "Invalid API key re_supersecret for person@example.com" }),
    );
    const original = nodemailer.createTransport;
    let smtpCalled = false;
    nodemailer.createTransport = (() => {
      smtpCalled = true;
      return { sendMail: async () => ({ messageId: "<smtp@example.com>" }), close() {} };
    }) as unknown as typeof nodemailer.createTransport;
    const errors: unknown[] = [];
    const consoleError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    try {
      await assert.rejects(() => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }), (error: unknown) => {
        assert.ok(error instanceof EmailDeliveryError);
        assert.equal(error.category, "authentication");
        assert.equal(error.provider, "resend");
        assert.equal(error.message, "Unable to send email");
        return true;
      });
      assert.equal(calls.length, 1);
      assert.equal(smtpCalled, false);
      const logged = JSON.stringify(errors);
      assert.equal(logged.includes("re_supersecret"), false);
      assert.equal(logged.includes("person@example.com"), false);
      assert.equal(logged.includes("r".repeat(32)), false);
    } finally {
      console.error = consoleError;
      nodemailer.createTransport = original;
    }
  });

  it("retries a rate limit and then accepts once", async () => {
    useResend();
    const calls = installFetch((_call, attempt) =>
      attempt < 3 ? jsonResponse(429, { message: "rate limited person@example.com" }, { "retry-after": "9" }) : jsonResponse(200, { id: "email_after_limit" }),
    );
    const sent = await sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" });
    assert.equal(sent.id, "email_after_limit");
    assert.equal(calls.length, 3);
    assert.equal(calls[0]?.key, calls[1]?.key);
    assert.equal(calls[1]?.key, calls[2]?.key);
  });

  it("retries a network failure and keeps the same idempotency key", async () => {
    useResend();
    const calls = installFetch((_call, attempt) => {
      if (attempt < 3) throw new TypeError("getaddrinfo ENOTFOUND api.resend.com for person@example.com");
      return jsonResponse(200, { id: "email_after_network" });
    });
    const sent = await sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" });
    assert.equal(sent.id, "email_after_network");
    assert.equal(calls.length, 3);
    assert.equal(calls[0]?.key, calls[2]?.key);
  });

  it("retries a timeout and does not send a second message or use SMTP", async () => {
    useResend();
    process.env.SMTP_HOST = "smtp.example.com";
    process.env.SMTP_USER = "info@smartcall.in";
    process.env.SMTP_PASS = "test-password";
    process.env.EMAIL_FROM = "Smartcall <info@smartcall.in>";
    const calls = installFetch((_call, attempt) => {
      if (attempt === 1) {
        const error = new Error("The operation timed out while sending to person@example.com");
        error.name = "TimeoutError";
        throw error;
      }
      return jsonResponse(200, { id: "email_same" });
    });
    const original = nodemailer.createTransport;
    nodemailer.createTransport = (() => {
      throw new Error("SMTP fallback");
    }) as unknown as typeof nodemailer.createTransport;
    try {
      const sent = await sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" });
      assert.equal(sent.id, "email_same");
      assert.equal(calls.length, 2);
      assert.equal(calls[0]?.key, calls[1]?.key);
    } finally {
      nodemailer.createTransport = original;
    }
  });

  it("stops after three timeouts and logs only the category", async () => {
    useResend();
    const calls = installFetch(() => {
      const error = new Error(`timed out with ${"r".repeat(32)}`);
      error.name = "TimeoutError";
      throw error;
    });
    const errors: unknown[] = [];
    const warnings: unknown[] = [];
    const consoleError = console.error;
    const consoleWarn = console.warn;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      await assert.rejects(() => sendEmail({ to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }), (error: unknown) => {
        assert.ok(error instanceof EmailDeliveryError);
        assert.equal(error.category, "timeout");
        return true;
      });
      assert.equal(
        await deliverEmail({ kind: "welcome", to: "person@example.com", subject: "Hi", html: "<p>Hi</p>" }),
        "skipped",
      );
      assert.equal(calls.length, 6);
      const logged = JSON.stringify({ errors, warnings });
      assert.match(logged, /timeout/);
      assert.equal(logged.includes("r".repeat(32)), false);
      assert.equal(logged.includes("person@example.com"), false);
      assert.equal(logged.includes("<p>Hi</p>"), false);
    } finally {
      console.error = consoleError;
      console.warn = consoleWarn;
    }
  });
});

describe("production email configuration", { concurrency: false }, () => {
  it("requires the selected provider and does not describe the secret", () => {
    assert.equal(
      productionEmailConfigurationError({ EMAIL_PROVIDER: "resend" }),
      "RESEND_API_KEY must be set to at least 32 characters in production",
    );
    assert.equal(
      productionEmailConfigurationError({
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "r".repeat(32),
        RESEND_FROM_EMAIL: "not-an-email",
      }),
      "RESEND_FROM_EMAIL must be a valid sender address in production",
    );
    assert.equal(
      productionEmailConfigurationError({
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "r".repeat(32),
        RESEND_FROM_EMAIL: "noreply@mail.smartcall.in",
        EMAIL_REPLY_TO: "bad address",
      }),
      "EMAIL_REPLY_TO must be a valid address in production",
    );
    assert.equal(
      productionEmailConfigurationError({
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "r".repeat(32),
        RESEND_FROM_EMAIL: "noreply@mail.smartcall.in",
        EMAIL_REPLY_TO: "info@smartcall.in",
      }),
      null,
    );
    assert.match(productionEmailConfigurationError({ EMAIL_PROVIDER: "other" }) ?? "", /smtp or resend/);
    assert.match(productionEmailConfigurationError({}) ?? "", /SMTP_HOST/);
    assert.equal(
      productionEmailConfigurationError({
        SMTP_HOST: "smtp.example.com",
        SMTP_USER: "info@smartcall.in",
        SMTP_PASS: "test-password",
        EMAIL_FROM: "Smartcall <info@smartcall.in>",
      }),
      null,
    );
  });

  it("fails production startup for an invalid selected provider without opening a connection", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    env.NODE_ENV = "production";
    delete process.env.NEXT_PHASE;
    delete process.env.RAZORPAY_DIAGNOSTICS;
    delete process.env.RAZORPAY_ENV;
    delete process.env.RAZORPAY_KEY_ID;
    process.env.AUTH_SECRET = "a".repeat(32);
    process.env.SUPPRESSION_HMAC_SECRET = "s".repeat(32);
    process.env.VAPI_WEBHOOK_SECRET = "v".repeat(16);
    process.env.CRON_SECRET = "c".repeat(32);
    process.env.OPS_MONITORING_SECRET = "o".repeat(32);
    process.env.RAZORPAY_WEBHOOK_SECRET = "w".repeat(8);
    process.env.RAZORPAY_KEY_SECRET = "k".repeat(8);
    process.env.APP_URL = "https://smartcall.in";
    process.env.MONGODB_URI = "mongodb://127.0.0.1:9/smartcall_production?directConnection=true&serverSelectionTimeoutMS=200";
    process.env.EMAIL_PROVIDER = "resend";
    delete process.env.RESEND_API_KEY;
    const calls = installFetch(() => {
      throw new Error("startup requested Resend");
    });
    await assert.rejects(register(), {
      message: "RESEND_API_KEY must be set to at least 32 characters in production",
    });
    process.env.RESEND_API_KEY = "r".repeat(32);
    process.env.RESEND_FROM_EMAIL = "noreply@mail.smartcall.in";
    process.env.EMAIL_REPLY_TO = "info@smartcall.in";
    await register();
    assert.equal(calls.length, 0);
  });
});
});
