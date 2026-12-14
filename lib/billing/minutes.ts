/**
 * Rounding policy for calling minutes.
 *
 * A call stores one duration, in whole seconds, taken from the provider.
 * Usage, ledger totals, and the subscription limit all use one figure:
 * the ceiling of the sum of those positive durations divided by 60.
 * 61 seconds is 2 minutes. 61 + 120 = 181 seconds is 4 minutes.
 * Two 30-second calls are 60 seconds, which is 1 minute.
 * A missing, zero, or negative duration adds nothing.
 * The first final duration for a call is kept. A repeated webhook does not
 * add that call again.
 */
export const MAX_CALL_DURATION_SECONDS = 24 * 60 * 60;

export function normalizeDurationSeconds(value: number): number | null {
  if (!Number.isFinite(value) || value < 0 || value > MAX_CALL_DURATION_SECONDS) return null;
  return Math.round(value);
}

/**
 * Whether this webhook may store a duration, and whether that duration is
 * the one the ledger locks. A later event for a call that is already billed
 * does not replace the stored seconds.
 */
export function decideStoredDuration(input: {
  alreadyBilled: boolean;
  billingFinal: boolean | null | undefined;
  terminal: boolean;
  incomingSeconds: number | null;
}): { storeSeconds: number | null; lockBilling: boolean } {
  if (input.alreadyBilled || input.incomingSeconds == null) {
    return { storeSeconds: null, lockBilling: false };
  }
  const lockBilling =
    input.billingFinal === true ||
    (input.billingFinal == null && input.terminal);
  const provisional = input.billingFinal === false && !lockBilling;
  if (!lockBilling && !provisional) {
    return { storeSeconds: null, lockBilling: false };
  }
  return { storeSeconds: input.incomingSeconds, lockBilling };
}

/** Period balance: ceil(sum of positive whole seconds / 60). */
export function periodMinutesFromSeconds(totalSeconds: number): number {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return 0;
  return Math.ceil(totalSeconds / 60);
}

export function periodMinutesFromDurations(durations: Array<number | null | undefined>): number {
  const total = durations.reduce<number>((sum, value) => {
    if (typeof value !== "number") return sum;
    const seconds = normalizeDurationSeconds(value);
    return seconds == null || seconds === 0 ? sum : sum + seconds;
  }, 0);
  return periodMinutesFromSeconds(total);
}

/**
 * The usage row is recomputed from call durations. The ledger stores each
 * call once. Both must describe the same seconds, and a lapsed subscription
 * is reported rather than treated as paid.
 */
export function reconcileUsageSnapshot(input: {
  usageMinutes: number;
  callDurationSeconds: number;
  ledgerDurationSeconds: number;
  subscriptionActive: boolean;
}) {
  return {
    usageMatchesCalls: input.usageMinutes === periodMinutesFromSeconds(input.callDurationSeconds),
    ledgerMatchesCalls: input.ledgerDurationSeconds === Math.max(0, Math.round(input.callDurationSeconds)),
    subscriptionActive: input.subscriptionActive,
  };
}
