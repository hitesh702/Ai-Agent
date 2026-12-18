import "@/lib/testing/install-node-async-local-storage";
import "@/lib/testing/require-launcher";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRequire } from "node:module";
import { SubscriptionStatus } from "@prisma/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "@/lib/api/errors";
import { hashPassword } from "@/lib/auth/password";
import { createSessionToken } from "@/lib/auth/session";
import { requestCycleEndCancellation } from "@/lib/billing/cancellation";
import { createRefundRequest, reviewRefundRequest } from "@/lib/billing/refunds";
import { applyVerifiedRazorpayEvent } from "@/lib/billing/razorpay/webhook-handler";
import { CancelSubscriptionForm, RefundRequestForm } from "@/component/billing/BillingAdminForms";
import { getUsageForBusiness } from "@/lib/billing/usage";
import { DeleteBusinessForm } from "@/component/privacy/DeleteBusinessForm";
import { getCurrentWorkspace } from "@/lib/workspace";
import { prisma } from "@/lib/db";
import { deleteOwnedBusiness } from "@/lib/privacy/deletion";
import { hasValidOperatorSecret } from "@/lib/security/operator-secret";

const suffix = `admin-${Date.now()}`;
const end = new Date("2027-01-18T00:00:00.000Z");

async function workspace() {
  const user = await prisma.user.create({
    data: { name: "Owner", email: `${suffix}-${Math.random().toString(16).slice(2)}@example.com`, passwordHash: "hash" },
  });
  const business = await prisma.business.create({ data: { ownerId: user.id, name: `Biz ${suffix}` } });
  const subscription = await prisma.subscription.create({
    data: {
      businessId: business.id,
      plan: "STARTER",
      status: SubscriptionStatus.ACTIVE,
      providerSubscriptionId: `sub_${suffix}`,
      paymentEnvironment: "test",
      currentPeriodStart: new Date("2026-12-18T00:00:00.000Z"),
      currentPeriodEnd: end,
    },
  });
  return { user, business, subscription };
}

function withSession<T>(token: string, run: () => Promise<T>): Promise<T> {
  const nodeRequire = createRequire(`${process.cwd()}/package.json`);
  const headersPath = nodeRequire.resolve("next/headers.js");
  const localRequire = createRequire(headersPath);
  const storage = localRequire("./dist/server/app-render/work-unit-async-storage.external.js")
    .workUnitAsyncStorage as { run<R>(store: unknown, fn: () => R): R };
  const pageStorage = localRequire("./dist/server/app-render/work-async-storage.external.js")
    .workAsyncStorage as { run<R>(store: unknown, fn: () => R): R };
  const { RequestCookies, ResponseCookies } = localRequire("./dist/server/web/spec-extension/cookies.js") as {
    RequestCookies: new (headers: Headers) => unknown;
    ResponseCookies: new (headers: Headers) => {
      set: (name: string, value: string, options: { httpOnly: boolean; sameSite: "lax"; path: string; secure: boolean }) => void;
    };
  };
  const headers = new Headers({ cookie: `callai_session=${token}` });
  const responseCookies = new ResponseCookies(headers);
  responseCookies.set("callai_session", token, { httpOnly: true, sameSite: "lax", path: "/", secure: false });
  const store = {
    type: "request",
    phase: "action",
    implicitTags: { headers: new WeakMap() },
    url: { pathname: "/dashboard/billing", search: "" },
    headers,
    cookies: new RequestCookies(headers),
    mutableCookies: responseCookies,
    userspaceMutableCookies: responseCookies,
    rootParams: {},
    resumeDataCache: null,
  };
  const page = { route: "/dashboard/billing", forceStatic: false, dynamicShouldError: false };
  return pageStorage.run(page, () => storage.run(store, run));
}

describe("subscription administration", () => {
  it("accepts cycle-end cancellation once and keeps the paid period", async () => {
    const { business, subscription } = await workspace();
    let calls = 0;
    const gateway = {
      async fetch() {
        return { status: "active", currentEnd: end };
      },
      async cancelAtCycleEnd() {
        calls += 1;
        return { status: "active", currentEnd: end };
      },
    };
    const first = await requestCycleEndCancellation({ businessId: business.id, confirm: true, gateway });
    const second = await requestCycleEndCancellation({ businessId: business.id, confirm: true, gateway });
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(calls, 1);
    const saved = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    assert.equal(saved.status, SubscriptionStatus.ACTIVE);
    assert.equal(saved.cancelAtCycleEnd, true);
    assert.equal(saved.cancellationStatus, "accepted");
    assert.equal(saved.currentPeriodEnd?.toISOString(), end.toISOString());
  });

  it("does not mark an ambiguous provider failure as accepted", async () => {
    const { business, subscription } = await workspace();
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    await assert.rejects(
      () => requestCycleEndCancellation({
        businessId: business.id,
        confirm: true,
        gateway: {
          async fetch() {
            return { status: "active", currentEnd: end };
          },
          async cancelAtCycleEnd() {
            throw timeout;
          },
        },
      }),
      (error: unknown) => error instanceof ApiError && error.status === 503,
    );
    const saved = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    assert.equal(saved.cancellationStatus, "uncertain");
    assert.equal(saved.status, SubscriptionStatus.ACTIVE);
  });

  it("refuses a refund for another tenant and a second refund after approval", async () => {
    const { user, business, subscription } = await workspace();
    const other = await prisma.business.create({
      data: { ownerId: user.id, name: `Other ${suffix}` },
    });
    const gateway = {
      async fetchPayment() {
        return {
          id: "pay_testpayment1",
          status: "captured",
          amountPaise: 59900,
          amountRefundedPaise: 0,
          currency: "INR",
          subscriptionId: subscription.providerSubscriptionId,
        };
      },
      async refund() {
        return { id: "rfnd_1", status: "processed" };
      },
    };
    await assert.rejects(
      () => createRefundRequest({
        businessId: other.id,
        actorUserId: user.id,
        providerPaymentId: "pay_testpayment1",
        amountPaise: 59900,
        reason: "duplicate",
        confirm: true,
        gateway,
      }),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
    const created = await createRefundRequest({
      businessId: business.id,
      actorUserId: user.id,
      providerPaymentId: "pay_testpayment1",
      amountPaise: 59900,
      reason: "duplicate",
      confirm: true,
      gateway,
    });
    assert.equal(created.status, "PENDING");
    const reviewed = await reviewRefundRequest({ requestId: created.id, decision: "approve", gateway });
    assert.equal(reviewed.status, "REFUNDED");
    const again = await reviewRefundRequest({ requestId: created.id, decision: "approve", gateway });
    assert.equal(again.duplicate, true);
  });

  it("lets one approval call the provider and keeps a timeout from sending a second refund", async () => {
    const { user, business, subscription } = await workspace();
    const paymentId = `pay_race${suffix.replace(/\D/g, "")}`;
    let refunds = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gateway = {
      async fetchPayment() {
        return {
          id: paymentId,
          status: "captured",
          amountPaise: 59900,
          amountRefundedPaise: 0,
          currency: "INR",
          subscriptionId: subscription.providerSubscriptionId,
        };
      },
      async refund() {
        refunds += 1;
        if (refunds === 1) {
          await gate;
          const error = new Error("timed out");
          error.name = "TimeoutError";
          throw error;
        }
        return { id: "rfnd_should_not_run", status: "processed" };
      },
    };
    const created = await createRefundRequest({
      businessId: business.id,
      actorUserId: user.id,
      providerPaymentId: paymentId,
      amountPaise: 10000,
      reason: "service_failure",
      confirm: true,
      gateway,
    });
    const first = reviewRefundRequest({ requestId: created.id, decision: "approve", gateway });
    const { RefundRequestModel } = await import("@/lib/models/mongoose");
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const current = await RefundRequestModel.findById(created.id).lean();
      if (current?.status === "PROCESSING") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await assert.rejects(
      () => reviewRefundRequest({ requestId: created.id, decision: "approve", gateway }),
      (error: unknown) => error instanceof ApiError && error.status === 409,
    );
    release();
    await assert.rejects(
      () => first,
      (error: unknown) => error instanceof ApiError && error.status === 503,
    );
    assert.equal(refunds, 1);
    await assert.rejects(
      () => reviewRefundRequest({
        requestId: created.id,
        decision: "approve",
        gateway: {
          ...gateway,
          async fetchPayment() {
            return {
              id: paymentId,
              status: "captured",
              amountPaise: 59900,
              amountRefundedPaise: 0,
              currency: "INR",
              subscriptionId: subscription.providerSubscriptionId,
            };
          },
        },
      }),
      (error: unknown) => error instanceof ApiError && error.status === 409,
    );
    assert.equal(refunds, 1);
    const reconciled = await reviewRefundRequest({
      requestId: created.id,
      decision: "approve",
      gateway: {
        async fetchPayment() {
          return {
            id: paymentId,
            status: "refunded",
            amountPaise: 59900,
            amountRefundedPaise: 10000,
            currency: "INR",
            subscriptionId: subscription.providerSubscriptionId,
          };
        },
        async refund() {
          refunds += 1;
          return { id: "rfnd_second", status: "processed" };
        },
      },
    });
    assert.equal(reconciled.status, "REFUNDED");
    assert.equal(refunds, 1);
  });

  it("rejects a partial refund that exceeds the remaining captured amount", async () => {
    const { user, business, subscription } = await workspace();
    const paymentId = `pay_part${suffix.replace(/\D/g, "")}`;
    const gateway = {
      async fetchPayment() {
        return {
          id: paymentId,
          status: "captured",
          amountPaise: 59900,
          amountRefundedPaise: 0,
          currency: "INR",
          subscriptionId: subscription.providerSubscriptionId,
        };
      },
      async refund() {
        return { id: "rfnd_part", status: "processed" };
      },
    };
    const first = await createRefundRequest({
      businessId: business.id,
      actorUserId: user.id,
      providerPaymentId: paymentId,
      amountPaise: 20000,
      reason: "duplicate",
      confirm: true,
      gateway,
    });
    assert.equal((await reviewRefundRequest({ requestId: first.id, decision: "approve", gateway })).status, "REFUNDED");
    await assert.rejects(
      () => createRefundRequest({
        businessId: business.id,
        actorUserId: user.id,
        providerPaymentId: paymentId,
        amountPaise: 40000,
        reason: "duplicate",
        confirm: true,
        gateway,
      }),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    );
    const second = await createRefundRequest({
      businessId: business.id,
      actorUserId: user.id,
      providerPaymentId: paymentId,
      amountPaise: 30000,
      reason: "service_failure",
      confirm: true,
      gateway,
    });
    assert.equal(second.status, "PENDING");
  });

  it("reconciles a refund webhook after the subscription row is gone and keeps a future cancellation", async () => {
    const { business, subscription } = await workspace();
    const paymentId = `pay_hook${suffix.replace(/\D/g, "")}`;
    const created = await createRefundRequest({
      businessId: business.id,
      actorUserId: "operator-test",
      providerPaymentId: paymentId,
      amountPaise: 1000,
      reason: "duplicate",
      confirm: true,
      gateway: {
        async fetchPayment() {
          return {
            id: paymentId,
            status: "captured",
            amountPaise: 59900,
            amountRefundedPaise: 0,
            currency: "INR",
            subscriptionId: subscription.providerSubscriptionId,
          };
        },
        async refund() {
          return { id: "rfnd_unused", status: "processed" };
        },
      },
    });
    await prisma.subscription.delete({ where: { id: subscription.id } });
    await applyVerifiedRazorpayEvent({
      event: "refund.processed",
      payload: { refund: { entity: { id: "rfnd_hook", payment_id: paymentId, amount: 1000 } } },
    });
    const { RefundRequestModel } = await import("@/lib/models/mongoose");
    const saved = await RefundRequestModel.findById(created.id).lean();
    assert.equal(saved?.status, "REFUNDED");

    const future = new Date("2027-06-01T00:00:00.000Z");
    const keptWorkspace = await workspace();
    await prisma.subscription.update({
      where: { id: keptWorkspace.subscription.id },
      data: {
        providerSubscriptionId: `sub_future_${suffix}`,
        currentPeriodEnd: future,
        status: SubscriptionStatus.ACTIVE,
      },
    });
    await applyVerifiedRazorpayEvent({
      event: "subscription.cancelled",
      payload: {
        subscription: {
          entity: {
            id: `sub_future_${suffix}`,
            status: "cancelled",
            current_end: Math.floor(future.getTime() / 1000),
            notes: { businessId: keptWorkspace.business.id },
          },
        },
      },
    });
    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: keptWorkspace.subscription.id } });
    assert.equal(after.status, SubscriptionStatus.ACTIVE);
    assert.equal(after.cancellationStatus, "accepted");
  });

  it("rejects an operator review without the operator secret", () => {
    process.env.OPERATOR_SECRET = "o".repeat(32);
    process.env.CRON_SECRET = "c".repeat(32);
    process.env.AUTH_SECRET = "a".repeat(32);
    process.env.OPS_MONITORING_SECRET = "m".repeat(32);
    const request = new Request("http://localhost/api/billing/refunds/review", {
      method: "POST",
      headers: { "x-operator-secret": "m".repeat(32) },
    });
    assert.equal(hasValidOperatorSecret(request), false);
    const allowed = new Request("http://localhost/api/billing/refunds/review", {
      method: "POST",
      headers: { "x-operator-secret": "o".repeat(32) },
    });
    assert.equal(hasValidOperatorSecret(allowed), true);
    delete process.env.OPERATOR_SECRET;
    assert.equal(hasValidOperatorSecret(allowed), false);
  });

  it("loads a signed-in workspace and renders the billing and deletion forms", async () => {
    process.env.AUTH_SECRET ??= "runtime-review-auth-secret-32ch";
    const password = "runtime-pass-1";
    const user = await prisma.user.create({
      data: {
        name: "Runtime Owner",
        email: `runtime-${suffix}@example.com`,
        passwordHash: await hashPassword(password),
      },
    });
    const business = await prisma.business.create({
      data: { ownerId: user.id, name: `Runtime ${suffix}` },
    });
    const other = await prisma.business.create({
      data: { ownerId: user.id, name: `Other runtime ${suffix}` },
    });
    await prisma.subscription.create({
      data: {
        businessId: business.id,
        plan: "STARTER",
        status: SubscriptionStatus.ACTIVE,
        providerSubscriptionId: `sub_runtime_${suffix}`,
        paymentEnvironment: "test",
        currentPeriodStart: new Date("2026-12-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
      },
    });
    const token = await createSessionToken({ userId: user.id, businessId: business.id, sessionVersion: 0 });
    const usage = await getUsageForBusiness(business.id);
    assert.equal(usage.subscription?.canRequestCancellation, true);
    const workspace = await withSession(token, () => getCurrentWorkspace());
    assert.equal(workspace.business.id, business.id);
    assert.equal(workspace.business.name, business.name);
    const billing = renderToStaticMarkup(createElement("section", null,
      createElement("h2", null, "Cancellation"),
      createElement(CancelSubscriptionForm, { effectiveAt: null }),
      createElement("h2", null, "Refund review"),
      createElement(RefundRequestForm, null),
    ));
    assert.match(billing, /stop renewal at the end of the current paid period/);
    assert.match(billing, /does not end access before that period/);
    assert.match(billing, /type="checkbox"/);
    assert.match(billing, /Request refund review/);
    const settings = renderToStaticMarkup(createElement("section", null,
      createElement("h2", null, "Delete workspace"),
      createElement(DeleteBusinessForm, { businessName: business.name }),
    ));
    assert.match(settings, /Delete workspace/);
    assert.match(settings, new RegExp(business.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(settings, /permanently deletes this workspace/);
    await assert.rejects(
      () => requestCycleEndCancellation({
        businessId: business.id,
        confirm: false,
        gateway: {
          async fetch() {
            throw new Error("provider should not be called");
          },
          async cancelAtCycleEnd() {
            throw new Error("provider should not be called");
          },
        },
      }),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    );
    await assert.rejects(
      () => deleteOwnedBusiness({
        businessId: business.id,
        userId: user.id,
        password,
        confirmName: "wrong name",
        stopCharging: async () => {
          throw new Error("provider should not be called");
        },
      }),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    );
    const removed = await deleteOwnedBusiness({
      businessId: other.id,
      userId: user.id,
      password,
      confirmName: other.name,
    });
    assert.equal(removed.deletedBusiness, true);
    assert.equal(await prisma.business.count({ where: { id: business.id } }), 1);
    assert.equal(await prisma.business.count({ where: { id: other.id } }), 0);
  });
});
