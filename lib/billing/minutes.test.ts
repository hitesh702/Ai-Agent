import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decideStoredDuration,
  normalizeDurationSeconds,
  periodMinutesFromDurations,
  periodMinutesFromSeconds,
  reconcileUsageSnapshot,
} from "./minutes";

describe("minute rounding", () => {
  it("rounds one call up and keeps zero and invalid durations at zero", () => {
    assert.equal(periodMinutesFromSeconds(125), 3);
    assert.equal(periodMinutesFromSeconds(61), 2);
    assert.equal(periodMinutesFromSeconds(60), 1);
    assert.equal(periodMinutesFromSeconds(0), 0);
    assert.equal(periodMinutesFromSeconds(-5), 0);
    assert.equal(normalizeDurationSeconds(Number.NaN), null);
  });

  it("bills the period from the sum of stored seconds, each call once", () => {
    assert.equal(periodMinutesFromSeconds(181), 4);
    assert.equal(periodMinutesFromDurations([61, 120, null, 0]), 4);
    assert.equal(periodMinutesFromDurations([125]), 3);
    assert.equal(periodMinutesFromDurations([30, 30]), 1);
    assert.equal(periodMinutesFromDurations([30, 30, 30]), 2);
    const once = periodMinutesFromDurations([125]);
    assert.equal(once, periodMinutesFromDurations([125]));
  });

  it("keeps the first final duration when a webhook is repeated", () => {
    const first = decideStoredDuration({
      alreadyBilled: false,
      billingFinal: true,
      terminal: true,
      incomingSeconds: 30,
    });
    assert.deepEqual(first, { storeSeconds: 30, lockBilling: true });
    const retry = decideStoredDuration({
      alreadyBilled: true,
      billingFinal: true,
      terminal: true,
      incomingSeconds: 90,
    });
    assert.deepEqual(retry, { storeSeconds: null, lockBilling: false });
    assert.equal(periodMinutesFromDurations([first.storeSeconds]), 1);
  });

  it("reconciles call seconds, the ledger, and subscription status", () => {
    const match = reconcileUsageSnapshot({
      usageMinutes: 4,
      callDurationSeconds: 181,
      ledgerDurationSeconds: 181,
      subscriptionActive: true,
    });
    assert.deepEqual(match, {
      usageMatchesCalls: true,
      ledgerMatchesCalls: true,
      subscriptionActive: true,
    });

    const drift = reconcileUsageSnapshot({
      usageMinutes: 1,
      callDurationSeconds: 181,
      ledgerDurationSeconds: 61,
      subscriptionActive: false,
    });
    assert.equal(drift.usageMatchesCalls, false);
    assert.equal(drift.ledgerMatchesCalls, false);
    assert.equal(drift.subscriptionActive, false);
  });
});
