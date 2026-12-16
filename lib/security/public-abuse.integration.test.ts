import "@/lib/testing/require-launcher";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import { POST as verifyEmail } from "@/app/api/auth/verify-email/route";
import { readWebhookBody } from "@/lib/telephony/webhook-guard";
import { ApiError } from "@/lib/api/errors";
import { enforceRegistrationLimits } from "@/lib/auth/service";
import { resetPasswordWithToken } from "@/lib/auth/password-reset";
import { enforceContactLimits } from "@/lib/contact/limits";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { getClientIp } from "@/lib/security/request";

describe("public abuse limits without a trusted client IP", () => {
  it("ignores a spoofed forwarding header and still limits registration by email", async () => {
    const previous = process.env.TRUSTED_PROXY_HOPS;
    delete process.env.TRUSTED_PROXY_HOPS;
    try {
      const headers = new Headers({ "x-forwarded-for": "203.0.113.5", "x-real-ip": "198.51.100.8" });
      assert.equal(getClientIp(headers), null);
      const email = `abuse-register-${Date.now()}@example.com`;
      for (let i = 0; i < RATE_LIMITS.registerByEmail.limit; i += 1) {
        assert.equal((await consumeRateLimit(RATE_LIMITS.registerByEmail, email)).allowed, true);
      }
      await assert.rejects(
        enforceRegistrationLimits(email, getClientIp(headers)),
        (error: unknown) => error instanceof ApiError && error.status === 429,
      );
      await enforceRegistrationLimits(`abuse-other-${Date.now()}@example.com`, null);
    } finally {
      if (previous === undefined) delete process.env.TRUSTED_PROXY_HOPS;
      else process.env.TRUSTED_PROXY_HOPS = previous;
    }
  });

  it("limits password reset attempts when no client IP is known", async () => {
    const token = `reset-${Date.now()}-token-value`;
    let limited = false;
    for (let i = 0; i < RATE_LIMITS.resetPasswordByToken.limit + 1; i += 1) {
      try {
        await resetPasswordWithToken({ token, password: "password123", ip: null });
      } catch (error) {
        assert.ok(error instanceof ApiError);
        if (error.status === 429) {
          assert.equal(i, RATE_LIMITS.resetPasswordByToken.limit);
          limited = true;
          break;
        }
        assert.equal(error.status, 400);
      }
    }
    assert.equal(limited, true);
  });

  it("limits contact submissions by email when the forwarding header is untrusted", async () => {
    const email = `abuse-contact-${Date.now()}@example.com`;
    for (let i = 0; i < RATE_LIMITS.contactByEmail.limit; i += 1) {
      assert.equal((await consumeRateLimit(RATE_LIMITS.contactByEmail, email)).allowed, true);
    }
    await assert.rejects(
      enforceContactLimits(email, null),
      (error: unknown) => error instanceof ApiError && error.status === 429,
    );
  });

  it("limits one verification token without blocking a different token", async () => {
    const token = `verify-${Date.now()}`;
    let limited = false;
    for (let i = 0; i < RATE_LIMITS.verifyEmailByToken.limit + 1; i += 1) {
      const response = await verifyEmail(
        new Request("http://127.0.0.1/api/auth/verify-email", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
          body: JSON.stringify({ token }),
        }),
      );
      if (response.status === 429) {
        assert.equal(i, RATE_LIMITS.verifyEmailByToken.limit);
        limited = true;
        break;
      }
      assert.equal(response.status, 400);
    }
    assert.equal(limited, true);
    const other = await verifyEmail(
      new Request("http://127.0.0.1/api/auth/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
        body: JSON.stringify({ token: `${token}-other` }),
      }),
    );
    assert.equal(other.status, 400);
  });

  it("does not let rejected webhooks share a bucket that blocks a valid signature", async () => {
    const previous = process.env.VAPI_WEBHOOK_SECRET;
    process.env.VAPI_WEBHOOK_SECRET = "test-webhook-secret";
    const body = JSON.stringify({ message: { type: "status-update" } });
    const timestamp = String(Date.now());
    const signature = createHmac("sha256", "test-webhook-secret").update(`${timestamp}.${body}`).digest("hex");
    try {
      for (let i = 0; i < 5; i += 1) {
        const rejected = await readWebhookBody(
          new Request("http://127.0.0.1/api/webhooks/vapi", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": "203.0.113.50",
              "x-signature": "ab".repeat(32),
              "x-timestamp": timestamp,
            },
            body,
          }),
        );
        assert.equal(rejected.ok, false);
        if (!rejected.ok) assert.equal(rejected.status, 401);
      }
      const accepted = await readWebhookBody(
        new Request("http://127.0.0.1/api/webhooks/vapi", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.50",
            "x-signature": signature,
            "x-timestamp": timestamp,
          },
          body,
        }),
      );
      assert.equal(accepted.ok, true);
    } finally {
      if (previous === undefined) delete process.env.VAPI_WEBHOOK_SECRET;
      else process.env.VAPI_WEBHOOK_SECRET = previous;
    }
  });
});
