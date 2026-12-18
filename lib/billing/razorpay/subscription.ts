

import "server-only";
import type Razorpay from "razorpay";
import { getRazorpayClient } from "./client";
import { subscriptionCreateParams, type SubscriptionCreateInput } from "./subscription-request";

type SubscriptionApi = Pick<Razorpay, "subscriptions">;

export async function createRazorpaySubscription(
  input: SubscriptionCreateInput,
  client: SubscriptionApi = getRazorpayClient(),
) {
  return client.subscriptions.create(subscriptionCreateParams(input));
}

export async function fetchRazorpayPayment(paymentId: string): Promise<{
  id: string;
  status: string;
  amountPaise: number | null;
  currency: string | null;
  orderId: string | null;
  subscriptionId: string | null;
  amountRefundedPaise: number;
}> {
  if (!paymentId.trim()) {
    throw new Error("Payment ID is required");
  }
  const payment = await getRazorpayClient().payments.fetch(paymentId);
  const amount = typeof payment.amount === "number" ? payment.amount : Number(payment.amount);
  const extra = payment as {
    id?: unknown;
    currency?: unknown;
    order_id?: unknown;
    subscription_id?: unknown;
    amount_refunded?: unknown;
  };
  const refunded = typeof extra.amount_refunded === "number" ? extra.amount_refunded : Number(extra.amount_refunded);
  return {
    id: typeof extra.id === "string" ? extra.id : paymentId,
    status: String(payment.status ?? ""),
    amountPaise: Number.isFinite(amount) ? amount : null,
    currency: typeof extra.currency === "string" ? extra.currency : null,
    orderId: typeof extra.order_id === "string" ? extra.order_id : null,
    subscriptionId: typeof extra.subscription_id === "string" ? extra.subscription_id : null,
    amountRefundedPaise: Number.isFinite(refunded) ? refunded : 0,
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
