import mongoose, { Schema } from "mongoose";
import { connectMongoDB } from "@/lib/mongodb";

const LOCK_TTL_MS = 20 * 60 * 1000;

const dialLockSchema = new Schema(
  {
    leadId: { type: String, required: true, unique: true },
    businessId: { type: String, required: true },
    callId: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { collection: "call_dial_locks", timestamps: true },
);
dialLockSchema.index({ expiresAt: 1 });

const DialLockModel =
  mongoose.models.CallDialLock || mongoose.model("CallDialLock", dialLockSchema);

let indexesReady: Promise<void> | null = null;

function ensureIndexes() {
  if (!indexesReady) {
    indexesReady = connectMongoDB().then(() => DialLockModel.createIndexes());
  }
  return indexesReady;
}

function isDuplicate(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 11000;
}

/**
 * One active dial per lead. The second request loses the unique insert.
 * An expired lock can be taken over. Releasing requires the same call id.
 */
export async function acquireDialLock(input: {
  leadId: string;
  businessId: string;
  callId: string;
  ttlMs?: number;
}): Promise<boolean> {
  await ensureIndexes();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + (input.ttlMs ?? LOCK_TTL_MS));
  const doc = {
    leadId: input.leadId,
    businessId: input.businessId,
    callId: input.callId,
    expiresAt,
  };
  try {
    await DialLockModel.create(doc);
    return true;
  } catch (error) {
    if (!isDuplicate(error)) throw error;
  }

  const replaced = await DialLockModel.findOneAndUpdate(
    { leadId: input.leadId, expiresAt: { $lte: now } },
    { $set: { businessId: input.businessId, callId: input.callId, expiresAt } },
  );
  return Boolean(replaced);
}

export async function releaseDialLock(leadId: string, callId: string) {
  await ensureIndexes();
  await DialLockModel.deleteOne({ leadId, callId });
}
