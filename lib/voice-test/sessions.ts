import mongoose, { Schema } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { createId } from "@/lib/models/ids";
import { connectMongoDB } from "@/lib/mongodb";
import type { TranscriptLine } from "@/lib/voice-test/state";

const STALE_MS = 12 * 60 * 1000;
const MAX_DURATION_SECONDS = 600;

type SessionStatus = "ACTIVE" | "COMPLETED" | "FAILED" | "EXPIRED";

type SessionDoc = {
  _id: string;
  businessId: string;
  userId: string;
  agentId: string;
  agentName: string;
  language: string;
  status: SessionStatus;
  transcript: TranscriptLine[];
  durationSeconds: number | null;
  errorMessage: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PublicBrowserVoiceTest = {
  id: string;
  agentId: string;
  agentName: string;
  language: string;
  status: SessionStatus;
  transcript: TranscriptLine[];
  durationSeconds: number | null;
  errorMessage: string | null;
  startedAt: string | null;
  endedAt: string | null;
};

const transcriptSchema = new Schema(
  {
    role: { type: String, enum: ["user", "assistant"], required: true },
    text: { type: String, required: true },
  },
  { _id: false },
);

const browserVoiceTestSchema = new Schema(
  {
    _id: { type: String, default: createId },
    businessId: { type: String, required: true },
    userId: { type: String, required: true },
    agentId: { type: String, required: true },
    agentName: { type: String, required: true },
    language: { type: String, required: true },
    status: { type: String, required: true, default: "ACTIVE" },
    transcript: { type: [transcriptSchema], default: [] },
    durationSeconds: { type: Number, default: null },
    errorMessage: { type: String, default: null },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
  },
  { collection: "browser_voice_tests", timestamps: true },
);

browserVoiceTestSchema.index({ businessId: 1, agentId: 1, createdAt: -1 });
browserVoiceTestSchema.index(
  { businessId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "ACTIVE" },
    name: "browser_voice_one_active",
  },
);

export const BrowserVoiceTestModel =
  (mongoose.models.BrowserVoiceTest as mongoose.Model<SessionDoc>) ||
  mongoose.model<SessionDoc>("BrowserVoiceTest", browserVoiceTestSchema);

/**
 * Every read and write includes the authenticated business id.
 * A session id from another business does not match.
 */
export function browserVoiceTestFilter(businessId: string, sessionId: string) {
  if (!businessId.trim() || !sessionId.trim()) {
    throw new Error("business and session are required");
  }
  return { _id: sessionId, businessId };
}

export function agentOwnershipWhere(businessId: string, agentId: string, activeOnly: boolean) {
  return {
    id: agentId,
    businessId,
    ...(activeOnly ? { active: true } : {}),
  };
}

function toPublic(doc: SessionDoc): PublicBrowserVoiceTest {
  return {
    id: doc._id,
    agentId: doc.agentId,
    agentName: doc.agentName,
    language: doc.language,
    status: doc.status,
    transcript: (doc.transcript ?? []).map((line) => ({
      role: line.role === "assistant" ? "assistant" : "user",
      text: line.text,
    })),
    durationSeconds: doc.durationSeconds,
    errorMessage: doc.errorMessage,
    startedAt: doc.startedAt ? new Date(doc.startedAt).toISOString() : null,
    endedAt: doc.endedAt ? new Date(doc.endedAt).toISOString() : null,
  };
}

function isDuplicate(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

export async function createBrowserVoiceTest(input: {
  businessId: string;
  userId: string;
  agentId: string;
  agentName: string;
  language: string;
}): Promise<PublicBrowserVoiceTest> {
  await connectMongoDB();
  // Index builds are asynchronous. Inserting before browser_voice_one_active
  // exists lets a second active session land without a duplicate-key error.
  await BrowserVoiceTestModel.init();
  const staleBefore = new Date(Date.now() - STALE_MS);
  await BrowserVoiceTestModel.updateMany(
    { businessId: input.businessId, status: "ACTIVE", createdAt: { $lt: staleBefore } },
    {
      $set: {
        status: "EXPIRED",
        endedAt: new Date(),
        errorMessage: "Session expired before it was completed.",
      },
    },
  );

  try {
    const created = await BrowserVoiceTestModel.create({
      businessId: input.businessId,
      userId: input.userId,
      agentId: input.agentId,
      agentName: input.agentName,
      language: input.language,
      status: "ACTIVE",
      transcript: [],
      startedAt: new Date(),
    });
    return toPublic(created.toObject());
  } catch (error) {
    if (isDuplicate(error)) {
      throw new ApiError(409, "A browser voice test is already running. End it before starting another.");
    }
    throw error;
  }
}

export async function completeBrowserVoiceTest(input: {
  businessId: string;
  sessionId: string;
  status: "COMPLETED" | "FAILED";
  durationSeconds: number;
  transcript: TranscriptLine[];
  errorMessage?: string;
}): Promise<PublicBrowserVoiceTest> {
  await connectMongoDB();
  const existing = await BrowserVoiceTestModel.findOne(
    browserVoiceTestFilter(input.businessId, input.sessionId),
  ).lean();
  if (!existing) throw new ApiError(404, "Voice test session not found");
  if (existing.status !== "ACTIVE") return toPublic(existing);

  const started = new Date(existing.startedAt ?? existing.createdAt).getTime();
  const elapsed = Math.min(
    MAX_DURATION_SECONDS,
    Math.max(0, Math.round((Date.now() - started) / 1000)),
  );
  const durationSeconds = Math.min(elapsed, input.durationSeconds);
  const errorMessage = input.errorMessage?.replace(/\p{Cc}/gu, "").slice(0, 300) || null;

  const updated = await BrowserVoiceTestModel.findOneAndUpdate(
    { ...browserVoiceTestFilter(input.businessId, input.sessionId), status: "ACTIVE" },
    {
      $set: {
        status: input.status,
        transcript: input.transcript,
        durationSeconds,
        errorMessage,
        endedAt: new Date(),
      },
    },
    { returnDocument: "after" },
  ).lean();

  return toPublic(updated ?? { ...existing, status: input.status });
}

export async function findLatestBrowserVoiceTest(
  businessId: string,
  agentId: string,
): Promise<PublicBrowserVoiceTest | null> {
  await connectMongoDB();
  const doc = await BrowserVoiceTestModel.findOne({ businessId, agentId })
    .sort({ createdAt: -1 })
    .lean();
  return doc ? toPublic(doc) : null;
}
