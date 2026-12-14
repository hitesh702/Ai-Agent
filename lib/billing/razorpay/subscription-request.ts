/**
 * Fields sent to Razorpay subscriptions.create.
 * Kept out of the server-only client module so tests can run without the SDK.
 */
export interface SubscriptionCreateInput {
  planId: string;
  totalCount: number;
  quantity?: number;
  customerNotify?: boolean;
  notes?: Record<string, string>;
}

export function subscriptionCreateParams(input: SubscriptionCreateInput) {
  if (!input.planId.trim()) {
    throw new Error("Razorpay Plan ID is required");
  }

  if (!Number.isInteger(input.totalCount) || input.totalCount < 1) {
    throw new Error("Invalid subscription total count");
  }

  const customerNotify: 0 | 1 = input.customerNotify === false ? 0 : 1;
  return {
    plan_id: input.planId,
    total_count: input.totalCount,
    quantity: input.quantity ?? 1,
    customer_notify: customerNotify,
    notes: input.notes ?? {},
  };
}
