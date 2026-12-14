import mongoose, { Schema } from "mongoose";
import { connectMongoDB } from "@/lib/mongodb";
import { getUsageForBusiness } from "@/lib/billing/usage";

const ledgerSchema = new Schema(
  {
    callId: { type: String, required: true, unique: true },
    businessId: { type: String, required: true, index: true },
    providerCallId: { type: String, default: null },
    durationSeconds: { type: Number, required: true },
    status: { type: String, required: true },
    endedReason: { type: String, default: null },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    subscriptionActive: { type: Boolean, required: true },
    plan: { type: String, default: null },
    periodStart: { type: Date, required: true },
  },
  { collection: "call_billing_events", timestamps: { createdAt: true, updatedAt: false } },
);
ledgerSchema.index({ businessId: 1, periodStart: 1 });

const LedgerModel =
  mongoose.models.CallBillingEvent || mongoose.model("CallBillingEvent", ledgerSchema);

let indexesReady: Promise<void> | null = null;

function ensureIndexes() {
  if (!indexesReady) {
    indexesReady = connectMongoDB().then(() => LedgerModel.createIndexes());
  }
  return indexesReady;
}

function isDuplicate(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 11000;
}

export async function hasCallBillingEvent(callId: string): Promise<boolean> {
  await ensureIndexes();
  const existing = await LedgerModel.exists({ callId });
  return Boolean(existing);
}

/**
 * Insert the billing event for this call. A second insert for the same call
 * is a duplicate and does not change the stored duration.
 */
export async function recordCallBillingOnce(input: {
  businessId: string;
  callId: string;
  providerCallId: string | null;
  durationSeconds: number;
  status: string;
  endedReason: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
}): Promise<"recorded" | "duplicate"> {
  await ensureIndexes();
  const usage = await getUsageForBusiness(input.businessId);
  try {
    await LedgerModel.create({
      callId: input.callId,
      businessId: input.businessId,
      providerCallId: input.providerCallId,
      durationSeconds: input.durationSeconds,
      status: input.status,
      endedReason: input.endedReason,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      subscriptionActive: usage.hasActiveSubscription,
      plan: usage.plan,
      periodStart: usage.periodStart,
    });
    return "recorded";
  } catch (error) {
    if (isDuplicate(error)) return "duplicate";
    throw error;
  }
}

export async function sumLedgerDurationSeconds(businessId: string, periodStart: Date) {
  await ensureIndexes();
  const rows = await LedgerModel.find({ businessId, periodStart }).select("durationSeconds").lean();
  return rows.reduce((sum, row) => sum + (typeof row.durationSeconds === "number" ? row.durationSeconds : 0), 0);
}
