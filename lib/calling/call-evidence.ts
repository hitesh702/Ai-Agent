import mongoose, { Schema } from "mongoose";
import { connectMongoDB } from "@/lib/mongodb";

const evidenceSchema = new Schema(
  {
    callId: { type: String, required: true, unique: true },
    businessId: { type: String, required: true },
    leadId: { type: String, required: true },
    consentStatus: { type: String, required: true },
    consentAt: { type: Date, required: true },
    consentVersion: { type: String, required: true },
    recordingAuthorized: { type: Boolean, required: true },
    recordingDisclosureText: { type: String, default: null },
    checkedAt: { type: Date, required: true },
  },
  { collection: "call_consent_evidence", timestamps: { createdAt: true, updatedAt: false } },
);

const EvidenceModel =
  mongoose.models.CallConsentEvidence || mongoose.model("CallConsentEvidence", evidenceSchema);

let indexesReady: Promise<void> | null = null;

function ensureIndexes() {
  if (!indexesReady) {
    indexesReady = connectMongoDB().then(() => EvidenceModel.createIndexes());
  }
  return indexesReady;
}

export async function saveCallEvidence(input: {
  callId: string;
  businessId: string;
  leadId: string;
  consentStatus: string;
  consentAt: Date;
  consentVersion: string;
  recordingAuthorized: boolean;
  recordingDisclosureText: string | null;
}) {
  await ensureIndexes();
  await EvidenceModel.updateOne(
    { callId: input.callId },
    {
      $setOnInsert: {
        ...input,
        checkedAt: new Date(),
      },
    },
    { upsert: true },
  );
}

export async function getCallEvidence(callId: string): Promise<{ recordingAuthorized: boolean } | null> {
  await ensureIndexes();
  const doc = await EvidenceModel.findOne({ callId }).select("recordingAuthorized").lean();
  if (!doc) return null;
  return { recordingAuthorized: doc.recordingAuthorized === true };
}
