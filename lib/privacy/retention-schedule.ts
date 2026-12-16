import mongoose, { Schema } from "mongoose";
import { prisma } from "@/lib/db";
import { reconcileRecordingDeletions } from "@/lib/privacy/recording-deletion";
import { runRetentionJob } from "@/lib/privacy/retention-service";
import { describeError, securityLog } from "@/lib/security/log";

const LOCK_MS = 60_000;
const BUSINESS_BATCH = 10;

const retentionLockSchema = new Schema(
  {
    _id: { type: String, required: true },
    lockedUntil: { type: Date, default: null },
    cursor: { type: String, default: null },
  },
  { collection: "retention_locks", timestamps: false },
);

const RetentionLockModel =
  mongoose.models.RetentionLock || mongoose.model("RetentionLock", retentionLockSchema);

export type RetentionScheduleResult =
  | { skipped: true; reason: "disabled" | "in_progress" }
  | { skipped: false; businesses: number; leadsAnonymized: number; nextCursor: string | null };

async function claim(now: Date) {
  const until = new Date(now.getTime() + LOCK_MS);
  try {
    return await RetentionLockModel.findOneAndUpdate(
      { _id: "retention", $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] },
      { $set: { lockedUntil: until } },
      { upsert: true, returnDocument: "after" },
    );
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? (error as { code?: unknown }).code : null;
    if (code === 11000) return null;
    throw error;
  }
}

/**
 * Scheduled retention stays off until RETENTION_JOB_ENABLED is exactly true.
 * One pass handles a bounded set of businesses, reconciles recording deletions
 * for those businesses, and can be resumed from the stored cursor.
 */
export async function runScheduledRetention(now = new Date()): Promise<RetentionScheduleResult> {
  if (process.env.RETENTION_JOB_ENABLED !== "true") {
    return { skipped: true, reason: "disabled" };
  }
  const claimed = await claim(now);
  if (!claimed) return { skipped: true, reason: "in_progress" };
  try {
    const cursor = typeof claimed.cursor === "string" && claimed.cursor ? claimed.cursor : undefined;
    // Compare the id directly so a deleted cursor row does not stall the pass.
    const businesses = await prisma.business.findMany({
      where: cursor ? { id: { gt: cursor } } : {},
      select: { id: true },
      orderBy: { id: "asc" },
      take: BUSINESS_BATCH,
    });
    let leadsAnonymized = 0;
    for (const business of businesses) {
      const result = await runRetentionJob({ businessId: business.id, now, limit: 50 });
      leadsAnonymized += result.leadsAnonymized;
      await reconcileRecordingDeletions({ businessId: business.id });
    }
    const nextCursor = businesses.length === BUSINESS_BATCH ? businesses.at(-1)?.id ?? null : null;
    await RetentionLockModel.updateOne(
      { _id: "retention" },
      { $set: { cursor: nextCursor, lockedUntil: new Date(0) } },
    );
    securityLog("info", "privacy.audit", {
      event: "RETENTION_RUN",
      businesses: businesses.length,
      leadsAnonymized,
    });
    return { skipped: false, businesses: businesses.length, leadsAnonymized, nextCursor };
  } catch (error) {
    await RetentionLockModel.updateOne({ _id: "retention" }, { $set: { lockedUntil: new Date(0) } }).catch(() => undefined);
    securityLog("error", "server.error", { action: "retention.schedule", error: describeError(error) });
    throw error;
  }
}
