import "@/lib/testing/require-launcher";
/**
 * Regression tests for the phase 1 security fixes.
 * Uses synthetic rows only. No customer data.
 */
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { hasValidCronSecret } from "@/lib/api/http";
import { resetPasswordWithToken } from "@/lib/auth/password-reset";
import { assessRazorpayConfirmation } from "@/lib/billing/razorpay/verification";
import { handleRazorpayWebhook } from "@/lib/billing/razorpay/webhook-handler";
import { GET as aiGet } from "@/app/api/ai/route";
import { GET as dbDiagnostic } from "@/app/api/mongodb-ts/route";
import { POST as testEmail } from "@/app/api/test-email/route";
import { prisma } from "@/lib/db";
import { RateLimitModel } from "@/lib/models/mongoose";
import { assertOperatorDiagnostic } from "@/lib/security/diagnostics";
import { consumeRateLimit, isRateLimited, rateLimitReads } from "@/lib/security/rate-limit";

const run = `p1-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const saved = {
  NODE_ENV: process.env.NODE_ENV,
  CRON_SECRET: process.env.CRON_SECRET,
  ENABLE_EMAIL_DIAGNOSTICS: process.env.ENABLE_EMAIL_DIAGNOSTICS,
  ENABLE_DB_DIAGNOSTICS: process.env.ENABLE_DB_DIAGNOSTICS,
  RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
};

function setNodeEnv(value: string | undefined) {
  if (value === "production" || value === "test" || value === "development") {
    Reflect.set(process.env, "NODE_ENV", value);
    return;
  }
  Reflect.deleteProperty(process.env, "NODE_ENV");
}

after(async () => {
  setNodeEnv(saved.NODE_ENV);
  restore("CRON_SECRET", saved.CRON_SECRET);
  restore("ENABLE_EMAIL_DIAGNOSTICS", saved.ENABLE_EMAIL_DIAGNOSTICS);
  restore("ENABLE_DB_DIAGNOSTICS", saved.ENABLE_DB_DIAGNOSTICS);
  restore("RAZORPAY_WEBHOOK_SECRET", saved.RAZORPAY_WEBHOOK_SECRET);
  await prisma.rateLimit.deleteMany({ where: { key: { contains: run } } });
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: "rzp:evt-phase1-" } } });
  await prisma.user.deleteMany({ where: { email: { contains: run } } });
  await prisma.$disconnect();
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

describe("diagnostic routes", () => {
  it("hides email and database diagnostics in production unless explicitly enabled", async () => {
    setNodeEnv("production");
    delete process.env.ENABLE_EMAIL_DIAGNOSTICS;
    delete process.env.ENABLE_DB_DIAGNOSTICS;

    const email = await testEmail(new Request("http://localhost/api/test-email", { method: "POST" }));
    const database = await dbDiagnostic(new Request("http://localhost/api/mongodb-ts"));
    assert.equal(email.status, 404);
    assert.equal(database.status, 404);
    const emailBody = await email.text();
    const databaseBody = await database.text();
    assert.doesNotMatch(emailBody, /resend|api[_-]?key|mongodb\+srv|@/i);
    assert.doesNotMatch(databaseBody, /mongodb\+srv|password|host/i);
  });

  it("rejects missing, empty, and wrong cron secrets", async () => {
    setNodeEnv("production");
    process.env.ENABLE_EMAIL_DIAGNOSTICS = "true";
    process.env.ENABLE_DB_DIAGNOSTICS = "true";
    process.env.CRON_SECRET = `cron-${run}`;

    const wrong = await testEmail(
      new Request("http://localhost/api/test-email", {
        method: "POST",
        headers: { "x-cron-secret": "not-the-secret" },
      }),
    );
    assert.equal(wrong.status, 401);

    process.env.CRON_SECRET = "   ";
    const empty = await dbDiagnostic(
      new Request("http://localhost/api/mongodb-ts", { headers: { "x-cron-secret": "   " } }),
    );
    assert.equal(empty.status, 401);
    assert.equal(hasValidCronSecret(new Request("http://x", { headers: { "x-cron-secret": "x" } })), false);
  });

  it("rejects a body that tries to choose the recipient", async () => {
    setNodeEnv("test");
    process.env.CRON_SECRET = `cron-${run}`;
    const response = await testEmail(
      new Request("http://localhost/api/test-email", {
        method: "POST",
        headers: { "content-type": "application/json", "x-cron-secret": process.env.CRON_SECRET },
        body: JSON.stringify({ to: "attacker@example.com" }),
      }),
    );
    assert.equal(response.status, 400);
    assert.doesNotMatch(await response.text(), /attacker@example.com/);
  });

  it("requires the operator gate before any diagnostic work", () => {
    setNodeEnv("production");
    delete process.env.ENABLE_DB_DIAGNOSTICS;
    assert.throws(
      () => assertOperatorDiagnostic(new Request("http://x"), "ENABLE_DB_DIAGNOSTICS"),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
  });
});

describe("conversation demo route", () => {
  it("is not available in production", async () => {
    setNodeEnv("production");
    const response = await aiGet(new NextRequest("http://localhost/api/ai?message=hello"));
    assert.equal(response.status, 404);
  });
});

describe("rate limit failures", () => {
  it("fails closed when the rate-limit store throws", async () => {
    const originalUpdate = RateLimitModel.findOneAndUpdate.bind(RateLimitModel);
    const originalFind = rateLimitReads.findByKey;
    RateLimitModel.findOneAndUpdate = (() => ({
      lean: () => Promise.reject(new Error("mongodb connection refused secret-host.example")),
    })) as unknown as typeof RateLimitModel.findOneAndUpdate;
    rateLimitReads.findByKey = async () => {
      throw new Error("mongodb connection refused secret-host.example");
    };
    try {
      await assert.rejects(
        () => consumeRateLimit({ name: `down-${run}`, limit: 1, windowMs: 1000 }, "subject"),
        (error: unknown) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.status, 503);
          assert.doesNotMatch(error.message, /secret-host|mongodb/i);
          return true;
        },
      );
      await assert.rejects(
        () => isRateLimited({ name: `down-${run}`, limit: 1, windowMs: 1000 }, "subject"),
        (error: unknown) => error instanceof ApiError && error.status === 503,
      );
    } finally {
      RateLimitModel.findOneAndUpdate = originalUpdate;
      rateLimitReads.findByKey = originalFind;
    }
  });

  it("does not allow more than the limit under concurrent requests", async () => {
    const rule = { name: `concurrent-${run}`, limit: 5, windowMs: 60_000 };
    const results = await Promise.all(
      Array.from({ length: 12 }, () => consumeRateLimit(rule, "same-subject")),
    );
    const allowed = results.filter((result) => result.allowed).length;
    assert.equal(allowed, 5);
    assert.equal(results.some((result) => !result.allowed), true);
  });
});

describe("password reset tokens", () => {
  it("are single-use and bump the session version", async () => {
    const token = `reset-${run}`;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const user = await prisma.user.create({
      data: {
        name: "Reset",
        email: `reset-${run}@example.com`,
        passwordHash: "old-hash",
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: new Date(Date.now() + 60_000),
        sessionVersion: 3,
      },
    });

    await resetPasswordWithToken({ token, password: "replacement-pass", ip: null });
    await assert.rejects(
      () => resetPasswordWithToken({ token, password: "another-password", ip: null }),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    );

    const savedUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(savedUser.passwordResetTokenHash, null);
    assert.equal(savedUser.passwordResetExpiresAt, null);
    assert.equal(savedUser.sessionVersion, 4);
    assert.notEqual(savedUser.passwordHash, "old-hash");
    assert.doesNotMatch(savedUser.passwordHash ?? "", /replacement-pass/);
  });
});

describe("Razorpay webhook", () => {
  it("rejects invalid signatures and duplicate event ids", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = `whsec-${run}`;
    const raw = JSON.stringify({ event: "subscription.activated", payload: { payment: { id: "pay_test" } } });
    const signature = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest("hex");
    const eventId = `evt-phase1-${run}`;

    const invalid = await handleRazorpayWebhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        body: raw,
        headers: { "x-razorpay-signature": "aa".repeat(32), "x-razorpay-event-id": eventId },
      }),
    );
    assert.equal(invalid.status, 400);
    assert.doesNotMatch(await invalid.text(), new RegExp(process.env.RAZORPAY_WEBHOOK_SECRET));

    const missingId = await handleRazorpayWebhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        body: raw,
        headers: { "x-razorpay-signature": signature },
      }),
    );
    assert.equal(missingId.status, 400);

    const first = await handleRazorpayWebhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        body: raw,
        headers: { "x-razorpay-signature": signature, "x-razorpay-event-id": eventId },
      }),
    );
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.received, true);
    assert.equal(firstBody.duplicate, undefined);
    assert.equal(firstBody.event, undefined);

    const second = await handleRazorpayWebhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        body: raw,
        headers: { "x-razorpay-signature": signature, "x-razorpay-event-id": eventId },
      }),
    );
    assert.equal(second.status, 200);
    assert.equal((await second.json()).duplicate, true);
  });

  it("does not treat a browser success payload as paid without server checks", () => {
    const captured = {
      event: "payment.captured",
      paymentId: "pay_123",
      orderId: "order_123",
      linkedOrderId: null,
      orderStatus: null,
      orderAmountPaise: null,
      currency: "INR",
      orderCurrency: null,
      remotePlanId: "plan_expected",
      expectedPlanId: "plan_expected",
      paymentSubscriptionId: "sub_123",
      expectedSubscriptionId: "sub_123",
      expectedAmountPaise: 59900,
      notedBusinessId: "biz_123",
      localBusinessId: "biz_123",
    };
    const accepted = assessRazorpayConfirmation({
      ...captured,
      subscriptionStatus: "active",
      paymentStatus: "captured",
      amountPaise: 59900,
    });
    assert.equal(accepted.ok, true);

    const authorized = assessRazorpayConfirmation({
      ...captured,
      event: "payment.authorized",
      subscriptionStatus: "authenticated",
      paymentStatus: "authorized",
      amountPaise: 59900,
    });
    assert.equal(authorized.ok, false);

    const wrongAmount = assessRazorpayConfirmation({
      ...captured,
      subscriptionStatus: "active",
      paymentStatus: "captured",
      amountPaise: 100,
    });
    assert.equal(wrongAmount.ok, false);

    const createdOnly = assessRazorpayConfirmation({
      ...captured,
      subscriptionStatus: "created",
      paymentStatus: "created",
      paymentSubscriptionId: null,
      amountPaise: 59900,
    });
    assert.equal(createdOnly.ok, false);
  });
});
