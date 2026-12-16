import mongoose from "mongoose";
import { connectMongoDB } from "@/lib/mongodb";
import {
  AppointmentModel,
  BillingUsageModel,
  OptOutRequestModel,
  PhoneSuppressionModel,
  RecordingDeletionModel,
  UserModel,
} from "@/lib/models/mongoose";

export const REQUIRED_INDEXES = [
  { collection: "users", name: "email_1", label: "user email" },
  { collection: "appointments", name: "slotKey_1", label: "appointment slotKey" },
  { collection: "browser_voice_tests", name: "browser_voice_one_active", label: "browser voice" },
  { collection: "phone_suppressions", name: "phone_suppression_business_key", label: "phone suppression" },
  { collection: "recording_deletions", name: "recording_deletion_one_per_call", label: "recording deletion" },
  { collection: "opt_out_requests", name: "opt_out_one_pending_per_lead", label: "opt-out request" },
  { collection: "billing_usages", name: "businessId_1_periodStart_1_periodEnd_1", label: "billing usage" },
] as const;

export type PreflightCheck = {
  label: string;
  ready: boolean;
  duplicates: number | null;
  action: "none" | "manual_review";
};

async function indexReady(collection: string, name: string) {
  const indexes = await mongoose.connection.collection(collection).indexes();
  return indexes.some((index) => index.name === name && index.unique === true);
}

async function duplicateCount(collection: string, pipeline: Record<string, unknown>[]) {
  const rows = await mongoose.connection
    .collection(collection)
    .aggregate<{ n: number }>([...pipeline, { $count: "n" }])
    .toArray();
  return rows[0]?.n ?? 0;
}

/**
 * Read-only. Missing indexes and duplicate keys are reported.
 * Nothing is dropped, rebuilt, or rewritten.
 */
export async function runIndexPreflight(): Promise<{ repairs: "none"; checks: PreflightCheck[] }> {
  await connectMongoDB();
  await Promise.all([
    UserModel.init(),
    AppointmentModel.init(),
    PhoneSuppressionModel.init(),
    RecordingDeletionModel.init(),
    OptOutRequestModel.init(),
    BillingUsageModel.init(),
  ]);
  const { BrowserVoiceTestModel } = await import("@/lib/voice-test/sessions");
  await BrowserVoiceTestModel.init();

  const checks: PreflightCheck[] = [];
  for (const spec of REQUIRED_INDEXES) {
    const ready = await indexReady(spec.collection, spec.name).catch(() => false);
    checks.push({ label: spec.label, ready, duplicates: null, action: ready ? "none" : "manual_review" });
  }

  const emailDuplicates = await duplicateCount("users", [
    { $group: { _id: "$email", n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
  ]);
  const slotDuplicates = await duplicateCount("appointments", [
    { $match: { slotKey: { $type: "string" } } },
    { $group: { _id: "$slotKey", n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
  ]);
  const voiceDuplicates = await duplicateCount("browser_voice_tests", [
    { $match: { status: "ACTIVE" } },
    { $group: { _id: "$businessId", n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
  ]);
  checks.push(
    { label: "duplicate user emails", ready: emailDuplicates === 0, duplicates: emailDuplicates, action: emailDuplicates ? "manual_review" : "none" },
    { label: "duplicate appointment slots", ready: slotDuplicates === 0, duplicates: slotDuplicates, action: slotDuplicates ? "manual_review" : "none" },
    { label: "duplicate active browser voice sessions", ready: voiceDuplicates === 0, duplicates: voiceDuplicates, action: voiceDuplicates ? "manual_review" : "none" },
  );
  return { repairs: "none", checks };
}
