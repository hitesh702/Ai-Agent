
import { createHmac, timingSafeEqual } from "crypto";

export function verifySubscriptionSignature(input: {
  paymentId: string;
  subscriptionId: string;
  signature: string;
}): boolean {
  const secret = process.env.RAZORPAY_KEY_SECRET?.trim();

  if (!secret) {
    throw new Error("RAZORPAY_KEY_SECRET is missing");
  }

  if (
    !input.paymentId ||
    !input.subscriptionId ||
    !/^[a-f0-9]{64}$/i.test(input.signature)
  ) {
    return false;
  }

  const expectedSignature = createHmac("sha256", secret)
    .update(`${input.paymentId}|${input.subscriptionId}`)
    .digest("hex");

  const expectedBuffer = Buffer.from(expectedSignature, "hex");
  const receivedBuffer = Buffer.from(input.signature, "hex");

  return (
    expectedBuffer.length === receivedBuffer.length &&
    timingSafeEqual(expectedBuffer, receivedBuffer)
  );
}

export type RazorpayConfirmationInput = {
  event: string;
  paymentId: string | null;
  paymentStatus: string;
  orderId: string | null;
  linkedOrderId: string | null;
  orderStatus: string | null;
  orderAmountPaise: number | null;
  currency: string | null;
  orderCurrency: string | null;
  subscriptionStatus: string;
  remotePlanId: string | null;
  expectedPlanId: string | null;
  paymentSubscriptionId: string | null;
  expectedSubscriptionId: string;
  amountPaise: number | null;
  expectedAmountPaise: number | null;
  notedBusinessId: string | null;
  localBusinessId: string;
};

export type RazorpayConfirmationReason =
  | "subscription"
  | "payment"
  | "subscription_mismatch"
  | "plan"
  | "amount"
  | "order"
  | "currency"
  | "business";

const CAPTURE_EVENTS = new Set([
  "payment.captured",
  "order.paid",
  "subscription.activated",
  "subscription.charged",
  "checkout.confirm",
]);

/**
 * Server-side checks after a webhook signature or checkout signature matches.
 * `authorized` is never enough. A browser success payload is not an input here.
 */
export function assessRazorpayConfirmation(
  input: RazorpayConfirmationInput,
): { ok: true } | { ok: false; reason: RazorpayConfirmationReason } {
  const event = input.event.toLowerCase();
  if (!CAPTURE_EVENTS.has(event)) return { ok: false, reason: "payment" };
  if (input.paymentStatus.toLowerCase() !== "captured") return { ok: false, reason: "payment" };
  if (!input.paymentId) return { ok: false, reason: "payment" };
  if (!input.orderId) return { ok: false, reason: "order" };
  if (input.currency?.toUpperCase() !== "INR") return { ok: false, reason: "currency" };
  if (!input.paymentSubscriptionId || input.paymentSubscriptionId !== input.expectedSubscriptionId) {
    return { ok: false, reason: "subscription_mismatch" };
  }
  if (!input.notedBusinessId || input.notedBusinessId !== input.localBusinessId) {
    return { ok: false, reason: "business" };
  }
  if (input.linkedOrderId && input.linkedOrderId !== input.orderId) {
    return { ok: false, reason: "order" };
  }

  const subscriptionStatus = input.subscriptionStatus.toLowerCase();
  if (subscriptionStatus === "cancelled" || subscriptionStatus === "completed" || subscriptionStatus === "halted") {
    return { ok: false, reason: "subscription" };
  }
  if (event === "subscription.activated" || event === "subscription.charged") {
    if (subscriptionStatus !== "active") return { ok: false, reason: "subscription" };
    if (!input.expectedPlanId || !input.remotePlanId || input.remotePlanId !== input.expectedPlanId) {
      return { ok: false, reason: "plan" };
    }
  } else if (input.remotePlanId && input.remotePlanId !== input.expectedPlanId) {
    return { ok: false, reason: "plan" };
  }

  if (event === "order.paid") {
    if (!input.linkedOrderId || input.orderStatus?.toLowerCase() !== "paid") {
      return { ok: false, reason: "order" };
    }
    if (input.orderAmountPaise !== input.amountPaise) return { ok: false, reason: "amount" };
    if (input.orderCurrency?.toUpperCase() !== "INR") return { ok: false, reason: "currency" };
  }

  if (input.expectedAmountPaise == null || input.amountPaise !== input.expectedAmountPaise) {
    return { ok: false, reason: "amount" };
  }
  return { ok: true };
}
