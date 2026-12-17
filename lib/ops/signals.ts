import mongoose, { Schema } from "mongoose";

const signalSchema = new Schema(
  {
    _id: { type: String, required: true },
    count: { type: Number, default: 0 },
    lastAt: { type: Date, default: null },
  },
  { collection: "ops_signals", timestamps: false },
);

const OpsSignalModel = mongoose.models.OpsSignal || mongoose.model("OpsSignal", signalSchema);

/** `smtp` is the observed count of SMTP and Resend delivery failures. It is not a new Resend outage by itself. */
export type OperationalSignal = "smtp" | "razorpay_webhook" | "vapi" | "cron";

/** Best-effort counter. A monitoring write must not change the caller's result. */
export async function noteOperationalSignal(name: OperationalSignal): Promise<void> {
  try {
    if (mongoose.connection.readyState !== 1) return;
    await OpsSignalModel.updateOne(
      { _id: name },
      { $inc: { count: 1 }, $set: { lastAt: new Date() } },
      { upsert: true },
    );
  } catch {
    // The product action already completed or already failed.
  }
}

export async function readOperationalSignals(): Promise<Record<OperationalSignal, number>> {
  const empty = { smtp: 0, razorpay_webhook: 0, vapi: 0, cron: 0 };
  try {
    if (mongoose.connection.readyState !== 1) return empty;
    const rows = await OpsSignalModel.find({ _id: { $in: Object.keys(empty) } }).lean();
    for (const row of rows) {
      const name = String(row._id) as OperationalSignal;
      if (name in empty) empty[name] = Number(row.count) || 0;
    }
    return empty;
  } catch {
    return empty;
  }
}
