/**
 * Billing periods come from Razorpay subscription current_start and current_end.
 * The plan price is not a cycle length, and this module does not invent dates.
 */

export type BillingPeriod = {
  start: Date;
  end: Date;
};

export type BillingPeriodDecision =
  | { action: "apply"; period: BillingPeriod }
  | { action: "keep" }
  | { action: "pending" };

export function unixBillingDate(value: unknown): Date | null {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const milliseconds = parsed > 10_000_000_000 ? parsed : parsed * 1000;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The subscription cycle Razorpay reports. Missing or inverted dates are not a period. */
export function providerBillingPeriod(input: {
  currentStart: unknown;
  currentEnd: unknown;
}): BillingPeriod | null {
  const start = unixBillingDate(input.currentStart);
  const end = unixBillingDate(input.currentEnd);
  if (!start || !end || end.getTime() <= start.getTime()) return null;
  return { start, end };
}

/**
 * Checkout verification and webhook activation both use this decision.
 * An equal or older end does not replace a stored period. A newer Razorpay
 * end replaces the stored start and end together.
 */
export function decideBillingPeriod(input: {
  currentStart: unknown;
  currentEnd: unknown;
  storedStart: Date | null;
  storedEnd: Date | null;
  status: string;
}): BillingPeriodDecision {
  if (input.status === "CANCELLED") return { action: "keep" };
  const incoming = providerBillingPeriod({
    currentStart: input.currentStart,
    currentEnd: input.currentEnd,
  });
  if (!incoming) return input.storedEnd ? { action: "keep" } : { action: "pending" };
  if (input.storedEnd && incoming.end.getTime() <= input.storedEnd.getTime()) {
    return { action: "keep" };
  }
  return { action: "apply", period: incoming };
}
