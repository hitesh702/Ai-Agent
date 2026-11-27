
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
  subscriptionStatus: string;
  paymentStatus: string;
  remotePlanId: string | null;
  expectedPlanId: string | null;
  paymentSubscriptionId: string | null;
  expectedSubscriptionId: string;
  amountPaise: number | null;
  expectedAmountPaise: number | null;
};

/**
 * Server-side checks after the checkout signature matches.
 * A browser "payment success" callback is not enough on its own.
 */
export function assessRazorpayConfirmation(
  input: RazorpayConfirmationInput,
): { ok: true } | { ok: false; reason: "subscription" | "payment" | "subscription_mismatch" | "plan" | "amount" } {
  const subscriptionStatus = input.subscriptionStatus.toLowerCase();
  if (subscriptionStatus !== "active" && subscriptionStatus !== "authenticated") {
    return { ok: false, reason: "subscription" };
  }
  const paymentStatus = input.paymentStatus.toLowerCase();
  if (paymentStatus !== "captured" && paymentStatus !== "authorized") {
    return { ok: false, reason: "payment" };
  }
  if (input.paymentSubscriptionId && input.paymentSubscriptionId !== input.expectedSubscriptionId) {
    return { ok: false, reason: "subscription_mismatch" };
  }
  if (!input.expectedPlanId || !input.remotePlanId || input.remotePlanId !== input.expectedPlanId) {
    return { ok: false, reason: "plan" };
  }
  if (input.expectedAmountPaise == null || input.amountPaise !== input.expectedAmountPaise) {
    return { ok: false, reason: "amount" };
  }
  return { ok: true };
}
