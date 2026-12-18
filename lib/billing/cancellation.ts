import { SubscriptionStatus } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { prisma } from "@/lib/db";
import { deliverEmail } from "@/lib/email/notify";
import { cancellationAcceptedEmail } from "@/lib/email/templates";
import { paymentEnvironment, storedPaymentEnvironment } from "@/lib/billing/razorpay/environment";
import { networkErrorCode } from "@/lib/ops/network-error";
import { securityLog } from "@/lib/security/log";

export type ProviderSubscriptionView = {
  status: string;
  currentEnd: Date | null;
};

export type CancelGateway = {
  fetch(subscriptionId: string): Promise<ProviderSubscriptionView>;
  cancelAtCycleEnd(subscriptionId: string): Promise<ProviderSubscriptionView>;
};

const OPENABLE = [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIALING];

export function cancellationProviderOutcome(
  view: ProviderSubscriptionView,
  now: Date,
): "scheduled" | "ended" | "unchanged" {
  const status = view.status.trim().toLowerCase();
  const end = view.currentEnd;
  const stillPaid = end instanceof Date && end.getTime() > now.getTime();
  if (status === "cancelled" || status === "completed" || status === "expired") {
    return stillPaid ? "scheduled" : "ended";
  }
  if ((status === "active" || status === "authenticated") && stillPaid) return "scheduled";
  return "unchanged";
}

export function cancellationFailureKind(error: unknown): "rejected" | "ambiguous" {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return "rejected";
  const status = error && typeof error === "object" && "statusCode" in error
    ? Number((error as { statusCode?: unknown }).statusCode)
    : NaN;
  if (status >= 400 && status < 500) return "rejected";
  const code = networkErrorCode(error);
  if (code !== "unlisted") return "ambiguous";
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "ambiguous";
  return "ambiguous";
}

/**
 * A confirmed cycle-end cancellation must not move the paid period later.
 * Charges that only describe the period already granted are still applied.
 */
export function renewalExtendsCancelledPeriod(
  cancellationStatus: string | null | undefined,
  effectiveAt: Date | null | undefined,
  nextEnd: Date,
): boolean {
  if (cancellationStatus !== "accepted" || !(effectiveAt instanceof Date)) return false;
  return nextEnd.getTime() > effectiveAt.getTime();
}

export async function requestCycleEndCancellation(input: {
  businessId: string;
  confirm: boolean;
  gateway: CancelGateway;
  now?: Date;
}) {
  if (input.confirm !== true) throw new ApiError(400, "Confirm cancellation to continue.");
  const now = input.now ?? new Date();
  const local = await prisma.subscription.findFirst({
    where: {
      businessId: input.businessId,
      status: { in: OPENABLE },
      paymentEnvironment: paymentEnvironment(),
    },
    orderBy: { createdAt: "desc" },
  });
  if (!local?.providerSubscriptionId) throw new ApiError(404, "No paid subscription can be cancelled.");
  if (storedPaymentEnvironment(local.paymentEnvironment) !== paymentEnvironment()) {
    throw new ApiError(409, "This subscription belongs to another payment environment.");
  }
  if (local.cancellationStatus === "accepted" && local.cancellationEffectiveAt) {
    return {
      status: "accepted" as const,
      effectiveAt: local.cancellationEffectiveAt,
      duplicate: true,
    };
  }

  const claim = await prisma.subscription.updateMany({
    where: {
      id: local.id,
      businessId: input.businessId,
      cancellationStatus: { notIn: ["accepted", "pending"] },
    },
    data: { cancellationStatus: "pending", cancellationRequestedAt: now },
  });
  let reconcileOnly = local.cancellationStatus === "uncertain";
  if (claim.count !== 1) {
    const current = await prisma.subscription.findFirst({
      where: { id: local.id, businessId: input.businessId },
    });
    if (current?.cancellationStatus === "accepted" && current.cancellationEffectiveAt) {
      return {
        status: "accepted" as const,
        effectiveAt: current.cancellationEffectiveAt,
        duplicate: true,
      };
    }
    const age = now.getTime() - (current?.cancellationRequestedAt?.getTime() ?? now.getTime());
    if (current?.cancellationStatus !== "pending" || age < 60_000) {
      throw new ApiError(409, "Cancellation is already being confirmed.");
    }
    reconcileOnly = true;
  }

  let view: ProviderSubscriptionView;
  try {
    if (reconcileOnly) {
      const fetched = await input.gateway.fetch(local.providerSubscriptionId);
      if (cancellationProviderOutcome(fetched, now) !== "unchanged") view = fetched;
      else view = await input.gateway.cancelAtCycleEnd(local.providerSubscriptionId);
    } else {
      view = await input.gateway.cancelAtCycleEnd(local.providerSubscriptionId);
    }
  } catch (error) {
    const kind = cancellationFailureKind(error);
    await prisma.subscription.updateMany({
      where: { id: local.id, businessId: input.businessId, cancellationStatus: "pending" },
      data: {
        cancellationStatus: kind === "rejected" ? "rejected" : "uncertain",
        cancellationRequestedAt: local.cancellationRequestedAt ?? now,
      },
    });
    securityLog("warn", "provider.error", { action: "subscription-cancel", category: kind });
    if (kind === "rejected") throw new ApiError(502, "The payment provider rejected cancellation.");
    throw new ApiError(503, "Cancellation could not be confirmed. It was not accepted.");
  }

  const outcome = cancellationProviderOutcome(view, now);
  if (outcome === "unchanged") {
    await prisma.subscription.updateMany({
      where: { id: local.id, businessId: input.businessId, cancellationStatus: "pending" },
      data: { cancellationStatus: "rejected", cancellationRequestedAt: local.cancellationRequestedAt ?? now },
    });
    throw new ApiError(502, "The payment provider did not accept cancellation.");
  }

  const effectiveAt = view.currentEnd && view.currentEnd.getTime() > now.getTime()
    ? view.currentEnd
    : local.currentPeriodEnd && local.currentPeriodEnd.getTime() > now.getTime()
      ? local.currentPeriodEnd
      : now;
  const ended = outcome === "ended";
  const saved = await prisma.subscription.updateMany({
    where: {
      id: local.id,
      businessId: input.businessId,
      cancellationStatus: "pending",
      status: { not: SubscriptionStatus.CANCELLED },
    },
    data: {
      cancelAtCycleEnd: true,
      cancellationStatus: "accepted",
      cancellationRequestedAt: local.cancellationRequestedAt ?? now,
      cancellationEffectiveAt: effectiveAt,
      status: ended ? SubscriptionStatus.CANCELLED : local.status,
    },
  });
  if (saved.count !== 1) {
    const current = await prisma.subscription.findFirst({
      where: { id: local.id, businessId: input.businessId },
    });
    if (current?.cancellationStatus === "accepted" && current.cancellationEffectiveAt) {
      return {
        status: "accepted" as const,
        effectiveAt: current.cancellationEffectiveAt,
        duplicate: true,
      };
    }
    throw new ApiError(409, "Cancellation is already being confirmed.");
  }
  await sendCancellationEmail(input.businessId, effectiveAt);
  securityLog("info", "billing.cancel_accepted", { businessId: input.businessId });
  return { status: "accepted" as const, effectiveAt, duplicate: false };
}

async function sendCancellationEmail(businessId: string, effectiveAt: Date) {
  const business = await prisma.business.findFirst({
    where: { id: businessId },
    select: { owner: { select: { email: true, name: true } } },
  });
  const email = business?.owner.email;
  if (!email) return;
  const message = cancellationAcceptedEmail(business.owner.name, effectiveAt);
  await deliverEmail({ kind: "subscription-cancel", to: email, ...message });
}
