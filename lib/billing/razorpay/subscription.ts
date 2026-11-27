

import "server-only";
import { getRazorpayClient } from "./client";

interface CreateSubscriptionInput {
  planId: string;
  totalCount: number;
  quantity?: number;
  customerNotify?: boolean;
  notes?: Record<string, string>;
}

export async function createRazorpaySubscription(
  input: CreateSubscriptionInput
) {
  if (!input.planId.trim()) {
    throw new Error("Razorpay Plan ID is required");
  }

  if (!Number.isInteger(input.totalCount) || input.totalCount < 1) {
    throw new Error("Invalid subscription total count");
  }

  const razorpay = getRazorpayClient();

  return razorpay.subscriptions.create({
    plan_id: input.planId,
    total_count: input.totalCount,
    quantity: input.quantity ?? 1,
    customer_notify: input.customerNotify === false ? 0 : 1,
    notes: input.notes ?? {},
  });
}

export async function fetchRazorpayPayment(paymentId: string): Promise<{
  status: string;
  amountPaise: number | null;
  subscriptionId: string | null;
}> {
  if (!paymentId.trim()) {
    throw new Error("Payment ID is required");
  }
  const payment = await getRazorpayClient().payments.fetch(paymentId);
  const amount = typeof payment.amount === "number" ? payment.amount : Number(payment.amount);
  const extra = payment as { subscription_id?: unknown };
  return {
    status: String(payment.status ?? ""),
    amountPaise: Number.isFinite(amount) ? amount : null,
    subscriptionId: typeof extra.subscription_id === "string" ? extra.subscription_id : null,
  };
}

export async function fetchRazorpaySubscription(
  subscriptionId: string
) {
  if (!subscriptionId.trim()) {
    throw new Error("Subscription ID is required");
  }

  const razorpay = getRazorpayClient();

  return razorpay.subscriptions.fetch(subscriptionId);
}

export async function cancelRazorpaySubscription(
  subscriptionId: string,
  cancelAtCycleEnd = true
) {
  if (!subscriptionId.trim()) {
    throw new Error("Subscription ID is required");
  }

  const razorpay = getRazorpayClient();

  return razorpay.subscriptions.cancel(
    subscriptionId,
    cancelAtCycleEnd
  );
}
