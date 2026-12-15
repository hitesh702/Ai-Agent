import "@/lib/testing/require-launcher";
/**
 * Browser voice session rows are stored in MongoDB.
 * Run with npm run test:integration.
 */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { verifyConnection } from "@/lib/testing/isolated-mongo";
import mongoose from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { completeBrowserVoiceTest, createBrowserVoiceTest } from "@/lib/voice-test/sessions";

describe("browser voice records", () => {
  const businessId = `voice-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  after(async () => {
    if (mongoose.connection.readyState !== 0) {
      await verifyConnection(mongoose.connection);
      await mongoose.connection.collection("browser_voice_tests").deleteMany({ businessId });
      await mongoose.disconnect();
    }
  });

  it("keeps an active test inside one business and hides it from another", async () => {
    const first = await createBrowserVoiceTest({
      businessId,
      userId: "user-1",
      agentId: "agent-1",
      agentName: "Admissions",
      language: "HINGLISH",
    });
    await verifyConnection(mongoose.connection);
    await mongoose.model("BrowserVoiceTest").syncIndexes();
    await assert.rejects(
      () =>
        createBrowserVoiceTest({
          businessId,
          userId: "user-1",
          agentId: "agent-1",
          agentName: "Admissions",
          language: "HINGLISH",
        }),
      (error: unknown) => error instanceof ApiError && error.status === 409,
    );
    await assert.rejects(
      () =>
        completeBrowserVoiceTest({
          businessId: "other-business",
          sessionId: first.id,
          status: "COMPLETED",
          durationSeconds: 12,
          transcript: [{ role: "user", text: "secret" }],
        }),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
    const saved = await completeBrowserVoiceTest({
      businessId,
      sessionId: first.id,
      status: "COMPLETED",
      durationSeconds: 12,
      transcript: [
        { role: "assistant", text: "Namaste" },
        { role: "user", text: "JEE fees?" },
      ],
    });
    assert.equal(saved.status, "COMPLETED");
    assert.equal(saved.transcript.length, 2);
    assert.ok((saved.durationSeconds ?? 0) <= 12);
    const stored = await mongoose.connection.collection("calls").findOne({ _id: first.id as never });
    assert.equal(stored, null);
  });
});
