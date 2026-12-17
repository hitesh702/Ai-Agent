import "@/lib/testing/require-launcher";
/**
 * Password reset, welcome, and verification mail through a mocked Resend API.
 * Uses the disposable local MongoDB from the test launcher. No message leaves the process.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, describe, it } from "node:test";
import nodemailer from "nodemailer";
import { sendNewAccountEmails } from "@/lib/auth/email-verification";
import { PASSWORD_RESET_SENT, requestPasswordReset } from "@/lib/auth/password-reset";
import { prisma } from "@/lib/db";
import { UserModel } from "@/lib/models/mongoose";

const run = `resend-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const KEYS = ["EMAIL_PROVIDER", "RESEND_API_KEY", "RESEND_FROM_EMAIL", "EMAIL_REPLY_TO", "APP_URL"] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]])) as Record<
  (typeof KEYS)[number],
  string | undefined
>;
const savedFetch = globalThis.fetch;

function restore() {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.fetch = savedFetch;
}

after(() => {
  restore();
});

describe("Resend product mail", () => {
  it("sends welcome, verification, and password reset through Resend only", async () => {
    process.env.EMAIL_PROVIDER = "resend";
    process.env.RESEND_API_KEY = "r".repeat(32);
    process.env.RESEND_FROM_EMAIL = "noreply@mail.smartcall.in";
    process.env.EMAIL_REPLY_TO = "info@smartcall.in";
    process.env.APP_URL = "https://app.example.com";

    const calls: Array<{ url: string; key: string | null; body: { subject?: string; text?: string; html?: string } }> = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(url),
        key: headers.get("Idempotency-Key"),
        body: JSON.parse(String(init?.body ?? "{}")) as { subject?: string; text?: string; html?: string },
      });
      assert.equal(headers.get("Authorization"), `Bearer ${"r".repeat(32)}`);
      return new Response(JSON.stringify({ id: `email_${calls.length}` }), { status: 200 });
    }) as typeof fetch;

    const original = nodemailer.createTransport;
    nodemailer.createTransport = (() => {
      throw new Error("SMTP fallback");
    }) as unknown as typeof nodemailer.createTransport;

    const email = `owner-${run}@example.com`;
    try {
      const user = await prisma.user.create({
        data: { name: "Asha <script>", email, passwordHash: "hash" },
      });
      await sendNewAccountEmails({ userId: user.id, email, name: user.name });
      const reset = await requestPasswordReset({ email, ip: null });
      assert.equal(reset.message, PASSWORD_RESET_SENT);

      assert.equal(calls.length, 3);
      assert.deepEqual(
        calls.map((call) => call.body.subject),
        ["Welcome to Smartcall", "Verify your Smartcall email", "Reset your Smartcall password"],
      );
      assert.match(calls[1]?.body.text ?? "", /https:\/\/app\.example\.com\/verify-email\?token=[a-f0-9]{64}/);
      assert.match(calls[2]?.body.text ?? "", /https:\/\/app\.example\.com\/reset-password\?token=[a-f0-9]{64}/);
      assert.match(calls[1]?.body.html ?? "", /Asha &lt;script&gt;/);
      assert.equal(new Set(calls.map((call) => call.key)).size, 3);

      const verifyToken = calls[1]?.body.text?.match(/token=([a-f0-9]{64})/)?.[1];
      const resetToken = calls[2]?.body.text?.match(/token=([a-f0-9]{64})/)?.[1];
      assert.ok(verifyToken && resetToken);
      const stored = await prisma.user.findUniqueOrThrow({ where: { email } });
      assert.equal(stored.passwordResetTokenHash, createHash("sha256").update(resetToken).digest("hex"));
      const verified = await UserModel.findById(user.id).lean<{ emailVerificationTokenHash?: string | null }>();
      assert.equal(verified?.emailVerificationTokenHash, createHash("sha256").update(verifyToken).digest("hex"));
      const logged = JSON.stringify(calls.map((call) => call.url));
      assert.equal(logged.includes("mongodb.net"), false);
    } finally {
      nodemailer.createTransport = original;
      restore();
    }
  });
});
