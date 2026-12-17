import { randomUUID } from "node:crypto";
import mongoose, { Schema } from "mongoose";

/** Same alert name stays quiet for 15 minutes after an attempt is finished. */
export const ALERT_COOLDOWN_MS = 15 * 60 * 1000;

/**
 * A crashed sender loses the claim after this window.
 * It is longer than the Telegram request timeout and shorter than the cooldown.
 */
export const ALERT_CLAIM_MS = 60_000;

const claimSchema = new Schema(
  {
    _id: { type: String, required: true },
    claimId: { type: String, default: "" },
    claimUntil: { type: Date, default: null },
    cooldownUntil: { type: Date, default: null },
    outcome: { type: String, default: "" },
  },
  { collection: "ops_alert_claims", timestamps: false },
);

const OpsAlertClaimModel =
  mongoose.models.OpsAlertClaim || mongoose.model("OpsAlertClaim", claimSchema);

export type AlertCooldownOutcome = "accepted" | "rejected" | "ambiguous";

export type AlertClaimResult =
  | { ok: true; claimId: string }
  | { ok: false; reason: "suppressed" | "unavailable" };

export interface AlertCoordinator {
  claim(name: string, now: Date): Promise<AlertClaimResult>;
  complete(name: string, claimId: string, now: Date, outcome: AlertCooldownOutcome): Promise<void>;
}

type ClaimRow = {
  cooldownUntil: number;
  claimUntil: number;
  claimId: string;
  outcome: AlertCooldownOutcome | "";
};

function alertKey(name: string): string | null {
  const key = name.trim();
  if (!/^[a-z0-9_-]{1,80}$/.test(key)) return null;
  return key;
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 11000;
}

/**
 * Durable claim beside the ops_signals counters.
 * One document per alert name. The update matches only when the previous
 * cooldown and claim have expired, so two instances cannot both win.
 * This is not exactly-once: Telegram has no transaction with this write.
 */
export const mongoAlertCoordinator: AlertCoordinator = {
  async claim(name, now) {
    const key = alertKey(name);
    if (!key) return { ok: false, reason: "unavailable" };
    if (mongoose.connection.readyState !== 1) return { ok: false, reason: "unavailable" };
    const claimId = randomUUID();
    const claimUntil = new Date(now.getTime() + ALERT_CLAIM_MS);
    try {
      const updated = await OpsAlertClaimModel.findOneAndUpdate(
        {
          _id: key,
          $and: [
            { $or: [{ cooldownUntil: null }, { cooldownUntil: { $lte: now } }] },
            { $or: [{ claimUntil: null }, { claimUntil: { $lte: now } }] },
          ],
        },
        { $set: { claimId, claimUntil, outcome: "claimed" } },
        { upsert: true, returnDocument: "after" },
      );
      if (!updated || updated.claimId !== claimId) return { ok: false, reason: "suppressed" };
      return { ok: true, claimId };
    } catch (error) {
      if (isDuplicateKey(error)) return { ok: false, reason: "suppressed" };
      return { ok: false, reason: "unavailable" };
    }
  },
  async complete(name, claimId, now, outcome) {
    const key = alertKey(name);
    if (!key || mongoose.connection.readyState !== 1) return;
    try {
      await OpsAlertClaimModel.updateOne(
        { _id: key, claimId },
        {
          $set: {
            outcome,
            claimUntil: new Date(0),
            cooldownUntil: new Date(now.getTime() + ALERT_COOLDOWN_MS),
          },
        },
      );
    } catch {
      // The claim expires on its own. A later sender may try again.
    }
  },
};

/** In-memory claim with the same rules. Tests use it. Production uses MongoDB. */
export function createMemoryAlertCoordinator(rows = new Map<string, ClaimRow>()): AlertCoordinator & {
  rows: Map<string, ClaimRow>;
} {
  return {
    rows,
    async claim(name, now) {
      const key = alertKey(name);
      if (!key) return { ok: false, reason: "unavailable" };
      const time = now.getTime();
      const row = rows.get(key);
      if (row && (row.cooldownUntil > time || row.claimUntil > time)) {
        return { ok: false, reason: "suppressed" };
      }
      const claimId = randomUUID();
      rows.set(key, { cooldownUntil: 0, claimUntil: time + ALERT_CLAIM_MS, claimId, outcome: "" });
      return { ok: true, claimId };
    },
    async complete(name, claimId, now, outcome) {
      const key = alertKey(name);
      if (!key) return;
      const row = rows.get(key);
      if (!row || row.claimId !== claimId) return;
      rows.set(key, {
        claimId,
        claimUntil: 0,
        cooldownUntil: now.getTime() + ALERT_COOLDOWN_MS,
        outcome,
      });
    },
  };
}
