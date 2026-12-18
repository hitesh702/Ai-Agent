import { ApiError } from "@/lib/api/errors";
import { prisma } from "@/lib/db";
import { connectMongoDB } from "@/lib/mongodb";
import { deliverEmail } from "@/lib/email/notify";
import { refundStatusEmail } from "@/lib/email/templates";
import { RefundRequestModel } from "@/lib/models/mongoose";
import { createId } from "@/lib/models/ids";
import { paymentEnvironment, storedPaymentEnvironment } from "@/lib/billing/razorpay/environment";
import { networkErrorCode } from "@/lib/ops/network-error";
import { securityLog } from "@/lib/security/log";

export const REFUND_REASONS = ["duplicate", "service_failure"] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];
export type RefundStatus = "PENDING" | "APPROVED" | "REJECTED" | "PROCESSING" | "REFUNDED" | "FAILED";

const OPEN = ["PENDING", "APPROVED", "PROCESSING"] as const;

export type PaymentView = {
  id: string;
  status: string;
  amountPaise: number;
  amountRefundedPaise: number;
  currency: string;
  subscriptionId: string | null;
};

export type RefundGateway = {
  fetchPayment(paymentId: string): Promise<PaymentView>;
  refund(paymentId: string, amountPaise: number): Promise<{ id: string; status: string }>;
};

export function refundAmountIsValid(amountPaise: number, payment: PaymentView): boolean {
  if (!Number.isInteger(amountPaise) || amountPaise < 1) return false;
  if (payment.currency.toUpperCase() !== "INR") return false;
  const remaining = payment.amountPaise - payment.amountRefundedPaise;
  return amountPaise <= remaining;
}

async function reservedRefundPaise(providerPaymentId: string, exceptId?: string) {
  const rows = await RefundRequestModel.find({
    providerPaymentId,
    status: { $in: ["PENDING", "APPROVED", "PROCESSING", "REFUNDED"] },
  }).select({ _id: 1, amountPaise: 1 }).lean();
  return rows.reduce((sum, row) => {
    if (exceptId && String(row._id) === exceptId) return sum;
    return sum + (Number.isInteger(row.amountPaise) ? row.amountPaise : 0);
  }, 0);
}

function withinRemaining(amountPaise: number, payment: PaymentView, reservedPaise: number) {
  return refundAmountIsValid(amountPaise, {
    ...payment,
    amountRefundedPaise: Math.max(payment.amountRefundedPaise, reservedPaise),
  });
}

function providerFailureKind(error: unknown): "rejected" | "ambiguous" {
  const status = error && typeof error === "object" && "statusCode" in error
    ? Number((error as { statusCode?: unknown }).statusCode)
    : NaN;
  if (status >= 400 && status < 500) return "rejected";
  if (networkErrorCode(error) !== "unlisted") return "ambiguous";
  return "ambiguous";
}

async function ownedSubscription(businessId: string, subscriptionId: string | null) {
  if (!subscriptionId) return null;
  return prisma.subscription.findFirst({
    where: {
      businessId,
      providerSubscriptionId: subscriptionId,
      paymentEnvironment: paymentEnvironment(),
    },
    select: { id: true, paymentEnvironment: true },
  });
}

export async function createRefundRequest(input: {
  businessId: string;
  actorUserId: string;
  providerPaymentId: string;
  amountPaise: number;
  reason: RefundReason;
  confirm: boolean;
  gateway: RefundGateway;
}) {
  if (input.confirm !== true) throw new ApiError(400, "Confirm the refund request to continue.");
  if (!/^pay_[A-Za-z0-9]+$/.test(input.providerPaymentId)) {
    throw new ApiError(400, "Enter the payment id from Razorpay.");
  }
  if (!REFUND_REASONS.includes(input.reason)) throw new ApiError(400, "Choose a review reason.");
  await RefundRequestModel.init();
  const existing = await RefundRequestModel.findOne({
    businessId: input.businessId,
    providerPaymentId: input.providerPaymentId,
    status: { $in: OPEN },
  }).lean();
  if (existing) {
    return { id: String(existing._id), status: existing.status as RefundStatus, duplicate: true };
  }

  const payment = await input.gateway.fetchPayment(input.providerPaymentId);
  if (payment.id !== input.providerPaymentId) throw new ApiError(400, "Payment could not be verified.");
  if (payment.status.toLowerCase() !== "captured" && payment.amountRefundedPaise <= 0) {
    throw new ApiError(400, "Only a captured payment can be reviewed.");
  }
  const reservedPaise = await reservedRefundPaise(input.providerPaymentId);
  if (!withinRemaining(input.amountPaise, payment, reservedPaise)) {
    throw new ApiError(400, "The refund amount is not valid for this payment.");
  }
  const owned = await ownedSubscription(input.businessId, payment.subscriptionId);
  if (!owned || storedPaymentEnvironment(owned.paymentEnvironment) !== paymentEnvironment()) {
    throw new ApiError(404, "That payment does not belong to this workspace.");
  }

  const id = createId();
  try {
    await RefundRequestModel.create({
      _id: id,
      businessId: input.businessId,
      actorUserId: input.actorUserId,
      providerPaymentId: input.providerPaymentId,
      providerSubscriptionId: payment.subscriptionId,
      reason: input.reason,
      status: "PENDING",
      amountPaise: input.amountPaise,
      currency: "INR",
      providerRefundId: null,
      updatedAt: new Date(),
    });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : null;
    if (code === 11000) {
      const raced = await RefundRequestModel.findOne({
        businessId: input.businessId,
        providerPaymentId: input.providerPaymentId,
        status: { $in: OPEN },
      }).lean();
      if (raced) return { id: String(raced._id), status: raced.status as RefundStatus, duplicate: true };
    }
    throw error;
  }
  securityLog("info", "billing.refund_requested", { businessId: input.businessId, action: input.reason });
  return { id, status: "PENDING" as const, duplicate: false };
}

export async function reviewRefundRequest(input: {
  requestId: string;
  decision: "approve" | "reject";
  gateway: RefundGateway;
}) {
  await RefundRequestModel.init();
  const row = await RefundRequestModel.findById(input.requestId).lean();
  if (!row) throw new ApiError(404, "Refund request not found.");
  if (row.status === "PROCESSING") return reconcileProcessingRefund(row, input.gateway);
  if (row.status !== "PENDING") {
    return { id: String(row._id), status: row.status as RefundStatus, duplicate: true };
  }
  if (input.decision === "reject") {
    const rejected = await RefundRequestModel.updateOne(
      { _id: row._id, status: "PENDING" },
      { $set: { status: "REJECTED", updatedAt: new Date() } },
    );
    if (rejected.modifiedCount !== 1) {
      const current = await RefundRequestModel.findById(row._id).lean();
      return { id: String(row._id), status: (current?.status ?? row.status) as RefundStatus, duplicate: true };
    }
    await notifyRefund(row.businessId, "rejected");
    securityLog("info", "billing.refund_rejected", { businessId: row.businessId });
    return { id: String(row._id), status: "REJECTED" as const, duplicate: false };
  }

  const claimed = await RefundRequestModel.updateOne(
    { _id: row._id, status: "PENDING" },
    { $set: { status: "PROCESSING", updatedAt: new Date() } },
  );
  if (claimed.modifiedCount !== 1) {
    const current = await RefundRequestModel.findById(row._id).lean();
    if (current?.status === "PROCESSING") return reconcileProcessingRefund(current, input.gateway);
    return { id: String(row._id), status: (current?.status ?? row.status) as RefundStatus, duplicate: true };
  }

  const payment = await input.gateway.fetchPayment(row.providerPaymentId);
  const reservedPaise = await reservedRefundPaise(row.providerPaymentId, String(row._id));
  const owned = await ownedSubscription(row.businessId, payment.subscriptionId);
  if (!owned || payment.id !== row.providerPaymentId || !withinRemaining(row.amountPaise, payment, reservedPaise)) {
    await RefundRequestModel.updateOne(
      { _id: row._id, status: "PROCESSING" },
      { $set: { status: "FAILED", updatedAt: new Date() } },
    );
    throw new ApiError(409, "The payment no longer matches this request.");
  }
  if (payment.amountRefundedPaise >= row.amountPaise && payment.amountRefundedPaise > 0) {
    await RefundRequestModel.updateOne(
      { _id: row._id, status: "PROCESSING" },
      { $set: { status: "REFUNDED", updatedAt: new Date() } },
    );
    await notifyRefund(row.businessId, "refunded");
    return { id: String(row._id), status: "REFUNDED" as const, duplicate: false };
  }

  let providerRefund: { id: string; status: string };
  try {
    providerRefund = await input.gateway.refund(row.providerPaymentId, row.amountPaise);
  } catch (error) {
    const kind = providerFailureKind(error);
    if (kind === "rejected") {
      await RefundRequestModel.updateOne(
        { _id: row._id, status: "PROCESSING" },
        { $set: { status: "FAILED", updatedAt: new Date() } },
      );
      securityLog("warn", "provider.error", { action: "refund", category: "rejected" });
      throw new ApiError(502, "The payment provider rejected the refund.");
    }
    securityLog("warn", "provider.error", { action: "refund", category: "ambiguous" });
    throw new ApiError(503, "The refund could not be confirmed. It was not marked refunded.");
  }

  const status: RefundStatus = providerRefund.status.toLowerCase() === "processed" ? "REFUNDED" : "PROCESSING";
  const updated = await RefundRequestModel.updateOne(
    { _id: row._id, status: "PROCESSING" },
    { $set: { status, providerRefundId: providerRefund.id, updatedAt: new Date() } },
  );
  if (updated.modifiedCount !== 1) {
    const current = await RefundRequestModel.findById(row._id).lean();
    return { id: String(row._id), status: (current?.status ?? status) as RefundStatus, duplicate: true };
  }
  if (status === "REFUNDED") await notifyRefund(row.businessId, "refunded");
  else await notifyRefund(row.businessId, "processing");
  securityLog("info", "billing.refund_reviewed", { businessId: row.businessId, action: status.toLowerCase() });
  return { id: String(row._id), status, duplicate: false };
}

async function reconcileProcessingRefund(
  row: { _id: unknown; businessId: string; providerPaymentId: string; amountPaise: number },
  gateway: RefundGateway,
) {
  const payment = await gateway.fetchPayment(row.providerPaymentId);
  const owned = await ownedSubscription(row.businessId, payment.subscriptionId);
  if (!owned || payment.id !== row.providerPaymentId) {
    throw new ApiError(409, "The payment no longer matches this request.");
  }
  if (payment.amountRefundedPaise >= row.amountPaise && payment.amountRefundedPaise > 0) {
    const saved = await RefundRequestModel.updateOne(
      { _id: row._id, status: "PROCESSING" },
      { $set: { status: "REFUNDED", updatedAt: new Date() } },
    );
    if (saved.modifiedCount === 1) await notifyRefund(row.businessId, "refunded");
    return { id: String(row._id), status: "REFUNDED" as const, duplicate: saved.modifiedCount !== 1 };
  }
  throw new ApiError(409, "A refund is already in progress and has not been confirmed.");
}

export async function listRefundRequests(businessId: string) {
  await RefundRequestModel.init();
  const rows = await RefundRequestModel.find({ businessId }).sort({ updatedAt: -1 }).limit(20).lean();
  return rows.map((row) => ({
    id: String(row._id),
    reason: row.reason as string,
    status: row.status as RefundStatus,
    amountPaise: row.amountPaise as number,
    updatedAt: row.updatedAt as Date,
  }));
}

export async function reconcileRefundFromWebhook(providerPaymentId: string | null) {
  if (!providerPaymentId || !/^pay_[A-Za-z0-9_]{1,80}$/.test(providerPaymentId)) {
    throw new Error("Refund webhook payment id is not usable");
  }
  await connectMongoDB();
  await markRefundRequestsRefunded(providerPaymentId);
}

export async function markRefundRequestsRefunded(providerPaymentId: string | null) {
  if (!providerPaymentId || !/^pay_[A-Za-z0-9_]{1,80}$/.test(providerPaymentId)) return;
  await RefundRequestModel.init();
  await RefundRequestModel.updateMany(
    { providerPaymentId, status: { $in: ["PENDING", "APPROVED", "PROCESSING"] } },
    { $set: { status: "REFUNDED", updatedAt: new Date() } },
  );
}

async function notifyRefund(businessId: string, status: string) {
  const business = await prisma.business.findFirst({
    where: { id: businessId },
    select: { owner: { select: { email: true, name: true } } },
  });
  if (!business?.owner.email) return;
  const message = refundStatusEmail(business.owner.name, status);
  await deliverEmail({ kind: "refund-status", to: business.owner.email, ...message });
}
