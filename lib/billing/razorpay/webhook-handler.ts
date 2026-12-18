import { SubscriptionStatus, type PrismaClient } from "@prisma/client";
import { NextResponse } from "next/server";
import { decideBillingPeriod } from "@/lib/billing/razorpay/billing-period";
import {
  paymentEnvironment,
  planIdBelongsToOtherEnvironment,
  planIdFor,
  storedPaymentEnvironment,
} from "@/lib/billing/razorpay/environment";
import { renewalExtendsCancelledPeriod } from "@/lib/billing/cancellation";
import { reconcileRefundFromWebhook } from "@/lib/billing/refunds";
import { billingEventEffect } from "@/lib/billing/razorpay/event-effect";
import { assessRazorpayConfirmation } from "@/lib/billing/razorpay/verification";
import { getPlan, normalizePlanName } from "@/lib/billing/plans";
import { deliverEmail } from "@/lib/email/notify";
import { noteOperationalSignal } from "@/lib/ops/signals";
import { paymentConfirmationEmail, subscriptionStatusEmail } from "@/lib/email/templates";
import { prisma } from "@/lib/db";
import { describeError, securityLog } from "@/lib/security/log";
import { verifyRazorpayWebhookSignature } from "./webhook";

const MAX_BODY_BYTES = 64_000;
const EVENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function json(status: number, body: { ok: boolean; received?: boolean; duplicate?: boolean; error?: string }) {
  return NextResponse.json(body, { status });
}

async function claimEvent(eventId: string, db: PrismaClient): Promise<"new" | "duplicate"> {
  const key = `rzp:${eventId}`.slice(0, 180);
  try {
    await db.rateLimit.create({
      data: {
        key,
        count: 1,
        resetAt: new Date(Date.now() + EVENT_TTL_MS),
      },
    });
    return "new";
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "P2002"
    ) {
      return "duplicate";
    }
    throw error;
  }
}

const HALT_EVENTS = new Set(["subscription.halted"]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function entityOf(container: unknown): Record<string, unknown> | null {
  const record = asRecord(container);
  if (!record) return null;
  return asRecord(record.entity) ?? record;
}

function stringField(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Event names only. Anything else is omitted so a payload cannot be written to the log. */
function safeEventType(parsed: unknown): string | null {
  const event = stringField(asRecord(parsed), "event");
  if (!event || event.length > 80 || !/^[A-Za-z0-9._-]+$/.test(event)) return null;
  return event;
}

type SignatureResult = "not_checked" | "missing" | "invalid" | "valid" | "unavailable";
type WebhookOutcome = "processed" | "duplicate" | "rejected" | "failed";

function amountPaise(payment: Record<string, unknown> | null): number | null {
  const amount = payment?.amount;
  const parsed = typeof amount === "number" ? amount : Number(amount);
  return Number.isFinite(parsed) ? parsed : null;
}

function expectedPlanId(plan: string): string | null {
  const name = normalizePlanName(plan);
  if (name !== "STARTER" && name !== "GROWTH") return null;
  return planIdFor(name);
}

class WebhookConfigError extends Error {
  constructor() {
    super("RAZORPAY_PLAN_NOT_CONFIGURED");
    this.name = "WebhookConfigError";
  }
}

/**
 * Apply one already-verified event. The business id in the payload is checked
 * against the subscription row and never selects a different business.
 */
export async function applyVerifiedRazorpayEvent(
  parsed: unknown,
  db: PrismaClient = prisma as unknown as PrismaClient,
  reconcileRefund: (paymentId: string | null) => Promise<void> = reconcileRefundFromWebhook,
) {
  const body = asRecord(parsed);
  const event = stringField(body, "event");
  const payload = asRecord(body?.payload);
  const subscription = entityOf(payload?.subscription);
  const payment = entityOf(payload?.payment);
  const providerSubscriptionId =
    stringField(subscription, "id") ?? stringField(payment, "subscription_id");
  if (!event) return;
  const effect = billingEventEffect(event);

  if (effect === "refund") {
    const refundEntity = entityOf(payload?.refund);
    const refundPaymentId = stringField(payment, "id") ?? stringField(refundEntity, "payment_id");
    if (!refundPaymentId) throw new Error("Refund webhook is missing the payment id");
    await reconcileRefund(refundPaymentId);
  }
  if (!providerSubscriptionId) return;

  const local = await db.subscription.findFirst({
    where: { providerSubscriptionId },
    orderBy: { createdAt: "desc" },
  });
  if (!local) return;

  if (storedPaymentEnvironment(local.paymentEnvironment) !== paymentEnvironment()) {
    securityLog("warn", "webhook.rejected", { route: "razorpay", reason: "environment" });
    return;
  }

  const paymentNotes = asRecord(payment?.notes);
  const subscriptionNotes = asRecord(subscription?.notes);
  const notedFromSubscription = stringField(subscriptionNotes, "businessId");
  const notedFromPayment = stringField(paymentNotes, "businessId");
  if (notedFromSubscription && notedFromPayment && notedFromSubscription !== notedFromPayment) {
    securityLog("warn", "webhook.rejected", {
      route: "razorpay",
      reason: "business_mismatch",
    });
    return;
  }
  const notedBusinessId = notedFromSubscription ?? notedFromPayment;
  const notedEnvironment = stringField(subscriptionNotes, "environment") ?? stringField(paymentNotes, "environment");
  if (notedEnvironment && notedEnvironment !== paymentEnvironment()) {
    securityLog("warn", "webhook.rejected", { route: "razorpay", reason: "environment" });
    return;
  }
  if (notedBusinessId && notedBusinessId !== local.businessId) {
    securityLog("warn", "webhook.rejected", {
      route: "razorpay",
      reason: "business_mismatch",
    });
    return;
  }

  if (effect === "ignore") return;
  if (effect === "payment_failed") {
    securityLog("info", "billing.payment_failed", { businessId: local.businessId });
    return;
  }

  const remoteEnd = typeof subscription?.current_end === "number" ? new Date(subscription.current_end * 1000) : null;
  const paidUntil = local.currentPeriodEnd && local.currentPeriodEnd.getTime() > Date.now()
    ? local.currentPeriodEnd
    : remoteEnd && remoteEnd.getTime() > Date.now()
      ? remoteEnd
      : null;
  if (effect === "cancel" && paidUntil) {
    await db.subscription.updateMany({
      where: {
        id: local.id,
        businessId: local.businessId,
        providerSubscriptionId,
        status: { not: SubscriptionStatus.CANCELLED },
      },
      data: {
        cancellationStatus: "accepted",
        cancelAtCycleEnd: true,
        cancellationEffectiveAt: local.cancellationEffectiveAt ?? paidUntil,
      },
    });
    return;
  }

  if (effect === "cancel" || effect === "refund") {
    await db.subscription.updateMany({
      where: {
        id: local.id,
        businessId: local.businessId,
        providerSubscriptionId,
        status: { not: SubscriptionStatus.CANCELLED },
      },
      data: { status: SubscriptionStatus.CANCELLED },
    });
    await notifySubscriptionOwner(db, local.businessId, effect === "refund" ? "refunded" : "cancelled");
    return;
  }

  if (HALT_EVENTS.has(event)) {
    if (local.status === SubscriptionStatus.CANCELLED) return;
    await db.subscription.updateMany({
      where: {
        id: local.id,
        businessId: local.businessId,
        providerSubscriptionId,
        status: { not: SubscriptionStatus.CANCELLED },
      },
      data: { status: SubscriptionStatus.PAST_DUE },
    });
    return;
  }

  if (event === "subscription.updated") {
    if (local.status === SubscriptionStatus.CANCELLED) return;
    const remotePlanId = stringField(subscription, "plan_id");
    if (planIdBelongsToOtherEnvironment(remotePlanId)) {
      securityLog("warn", "webhook.rejected", { route: "razorpay", reason: "environment" });
      return;
    }
    const starter = planIdFor("STARTER");
    const growth = planIdFor("GROWTH");
    const nextPlan =
      remotePlanId && remotePlanId === starter
        ? "STARTER"
        : remotePlanId && remotePlanId === growth
          ? "GROWTH"
          : null;
    if (!nextPlan) {
      securityLog("warn", "webhook.rejected", { route: "razorpay", reason: "plan" });
      return;
    }
    await db.subscription.updateMany({
      where: {
        id: local.id,
        businessId: local.businessId,
        providerSubscriptionId,
        status: { not: SubscriptionStatus.CANCELLED },
      },
      data: { plan: nextPlan },
    });
    return;
  }

  if (effect !== "activate") return;
  if (local.status === SubscriptionStatus.CANCELLED) return;

  const planId = expectedPlanId(local.plan);
  if (!planId) throw new WebhookConfigError();
  if (planIdBelongsToOtherEnvironment(stringField(subscription, "plan_id"))) {
    securityLog("warn", "webhook.rejected", { route: "razorpay", reason: "environment" });
    return;
  }
  const planName = normalizePlanName(local.plan);
  const monthlyPrice = planName ? getPlan(planName).monthlyPrice : null;

  const order = entityOf(payload?.order);
  const assessment = assessRazorpayConfirmation({
    event,
    paymentId: stringField(payment, "id"),
    paymentStatus: stringField(payment, "status") ?? "",
    orderId: stringField(payment, "order_id"),
    linkedOrderId: stringField(order, "id"),
    orderStatus: stringField(order, "status"),
    orderAmountPaise: amountPaise(order),
    currency: stringField(payment, "currency"),
    orderCurrency: stringField(order, "currency"),
    subscriptionStatus: stringField(subscription, "status") ?? "",
    remotePlanId: stringField(subscription, "plan_id"),
    expectedPlanId: planId,
    paymentSubscriptionId: stringField(payment, "subscription_id"),
    expectedSubscriptionId: providerSubscriptionId,
    amountPaise: amountPaise(payment),
    expectedAmountPaise: monthlyPrice == null ? null : monthlyPrice * 100,
    notedBusinessId,
    localBusinessId: local.businessId,
  });
  if (!assessment.ok) {
    securityLog("warn", "webhook.rejected", {
      route: "razorpay",
      reason: assessment.reason,
    });
    return;
  }

  const period = decideBillingPeriod({
    currentStart: subscription?.current_start,
    currentEnd: subscription?.current_end,
    storedStart: local.currentPeriodStart,
    storedEnd: local.currentPeriodEnd,
    status: local.status,
  });
  if (period.action === "pending") {
    securityLog("warn", "webhook.rejected", { route: "razorpay", reason: "period" });
    return;
  }
  if (period.action === "keep") return;
  if (renewalExtendsCancelledPeriod(local.cancellationStatus, local.cancellationEffectiveAt, period.period.end)) {
    securityLog("warn", "billing.renewal_blocked", { businessId: local.businessId });
    return;
  }
  await db.subscription.updateMany({
    where: {
      id: local.id,
      businessId: local.businessId,
      providerSubscriptionId,
      status: { not: SubscriptionStatus.CANCELLED },
    },
    data: {
      status: SubscriptionStatus.ACTIVE,
      currentPeriodStart: period.period.start,
      currentPeriodEnd: period.period.end,
    },
  });
  await notifySubscriptionOwner(db, local.businessId, "active", local.plan);
}

async function notifySubscriptionOwner(
  db: PrismaClient,
  businessId: string,
  status: string,
  plan?: string,
) {
  try {
    const business = await db.business.findUnique({
      where: { id: businessId },
      select: { ownerId: true },
    });
    if (!business) return;
    const owner = await db.user.findUnique({
      where: { id: business.ownerId },
      select: { email: true, name: true },
    });
    if (!owner?.email) return;
    const message =
      status === "active"
        ? paymentConfirmationEmail(owner.name || "there", plan || "subscription")
        : subscriptionStatusEmail(owner.name || "there", status);
    await deliverEmail({
      kind: status === "active" ? "payment" : "subscription",
      to: owner.email,
      ...message,
    });
  } catch {
    securityLog("warn", "email.failed", { kind: "subscription" });
  }
}

/**
 * Verifies a Razorpay webhook and records its event id once.
 * Subscription activation runs only after the signature matches.
 * A processing failure deletes that claim so Razorpay can retry the same event.
 */
export async function handleRazorpayWebhook(
  request: Request,
  db: PrismaClient = prisma as unknown as PrismaClient,
  options: { reconcileRefund?: (paymentId: string | null) => Promise<void> } = {},
) {
  const eventIdHeader = request.headers.get("x-razorpay-event-id")?.trim() || null;
  const eventId = eventIdHeader && eventIdHeader.length <= 120 ? eventIdHeader : null;
  let eventType: string | null = null;
  let signatureResult: SignatureResult = "not_checked";

  securityLog("info", "webhook.received", { route: "razorpay", eventId });

  function finish(
    level: "info" | "warn" | "error",
    status: number,
    body: { ok: boolean; received?: boolean; duplicate?: boolean; error?: string },
    outcome: WebhookOutcome,
    reason?: string,
    error?: string,
  ) {
    if (outcome === "failed") void noteOperationalSignal("razorpay_webhook");
    securityLog(level, outcome === "rejected" || outcome === "failed" ? "webhook.rejected" : "webhook.completed", {
      route: "razorpay",
      eventId,
      eventType,
      signatureResult,
      outcome,
      status,
      ...(reason ? { reason } : {}),
      ...(error ? { error } : {}),
    });
    return json(status, body);
  }

  try {
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
      return finish("warn", 413, { ok: false, error: "Request body is too large" }, "rejected", "body_too_large");
    }

    const signature = request.headers.get("x-razorpay-signature");
    if (!signature) {
      signatureResult = "missing";
      return finish("warn", 400, { ok: false, error: "Invalid webhook signature" }, "rejected", "missing_signature");
    }

    let valid = false;
    try {
      valid = verifyRazorpayWebhookSignature(rawBody, signature);
    } catch (error) {
      signatureResult = "unavailable";
      return finish(
        "error",
        503,
        { ok: false, error: "Webhook is not configured" },
        "failed",
        "verifier_unavailable",
        describeError(error),
      );
    }
    if (!valid) {
      signatureResult = "invalid";
      return finish("warn", 400, { ok: false, error: "Invalid webhook signature" }, "rejected", "bad_signature");
    }
    signatureResult = "valid";

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return finish("warn", 400, { ok: false, error: "Invalid webhook payload" }, "rejected", "invalid_payload");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return finish("warn", 400, { ok: false, error: "Invalid webhook payload" }, "rejected", "invalid_payload");
    }
    eventType = safeEventType(parsed);

    if (!eventId) {
      return finish("warn", 400, { ok: false, error: "Invalid webhook payload" }, "rejected", "missing_event_id");
    }

    const claim = await claimEvent(eventId, db);
    if (claim === "duplicate") {
      return finish("info", 200, { ok: true, received: true, duplicate: true }, "duplicate");
    }

    try {
      await applyVerifiedRazorpayEvent(parsed, db, options.reconcileRefund ?? reconcileRefundFromWebhook);
    } catch (error) {
      await db.rateLimit.delete({ where: { key: `rzp:${eventId}`.slice(0, 180) } }).catch(() => undefined);
      if (error instanceof WebhookConfigError) {
        return finish("error", 503, { ok: false, error: "Webhook is not configured" }, "failed", "plan_not_configured");
      }
      return finish(
        "error",
        500,
        { ok: false, error: "Webhook processing failed" },
        "failed",
        "processing_failed",
        describeError(error),
      );
    }

    return finish("info", 200, { ok: true, received: true }, "processed");
  } catch (error) {
    return finish(
      "error",
      500,
      { ok: false, error: "Webhook processing failed" },
      "failed",
      "processing_failed",
      describeError(error),
    );
  }
}
