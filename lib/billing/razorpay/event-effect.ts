export type BillingEventEffect =
  | "activate"
  | "cancel"
  | "past_due"
  | "plan"
  | "payment_failed"
  | "refund"
  | "ignore";

/** What a Razorpay event is allowed to do. Authorized and failed payments never grant access. */
export function billingEventEffect(event: string): BillingEventEffect {
  if (event === "payment.authorized" || event === "subscription.authenticated") return "ignore";
  if (event === "payment.failed" || event === "subscription.pending") return "payment_failed";
  if (event === "payment.refunded" || event === "refund.processed") return "refund";
  if (event === "subscription.cancelled" || event === "subscription.completed") return "cancel";
  if (event === "subscription.halted") return "past_due";
  if (event === "subscription.updated") return "plan";
  if (
    event === "payment.captured" ||
    event === "order.paid" ||
    event === "subscription.activated" ||
    event === "subscription.charged"
  ) {
    return "activate";
  }
  return "ignore";
}
