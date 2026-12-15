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

const sessionInput = {
  userId: "user-1",
  agentId: "agent-1",
  agentName: "Admissions",
  language: "HINGLISH",
};

describe("browser voice records", () => {
  const businessId = `voice-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const extraBusinessIds: string[] = [];

  after(async () => {
    if (mongoose.connection.readyState !== 0) {
      await verifyConnection(mongoose.connection);
      await mongoose.connection.collection("browser_voice_tests").deleteMany({
        businessId: { $in: [businessId, ...extraBusinessIds] },
      });
      await mongoose.disconnect();
    }
  });

  it("keeps an active test inside one business and hides it from another", async () => {
    const first = await createBrowserVoiceTest({
      businessId,
      ...sessionInput,
    });
    await verifyConnection(mongoose.connection);
    await mongoose.model("BrowserVoiceTest").syncIndexes();
    await assert.rejects(
      () =>
        createBrowserVoiceTest({
          businessId,
          ...sessionInput,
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

  it("rejects a second active session that starts at the same time", async () => {
    const business = `voice-concurrent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    extraBusinessIds.push(business);
    const results = await Promise.allSettled([
      createBrowserVoiceTest({ businessId: business, ...sessionInput }),
      createBrowserVoiceTest({ businessId: business, ...sessionInput }),
    ]);
    const created = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(created.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].reason instanceof ApiError && rejected[0].reason.status === 409);
    const active = await mongoose.connection.collection("browser_voice_tests").countDocuments({
      businessId: business,
      status: "ACTIVE",
    });
    assert.equal(active, 1);
  });

  it("allows a new session after the active one is completed", async () => {
    const business = `voice-completed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    extraBusinessIds.push(business);
    const first = await createBrowserVoiceTest({ businessId: business, ...sessionInput });
    await completeBrowserVoiceTest({
      businessId: business,
      sessionId: first.id,
      status: "COMPLETED",
      durationSeconds: 4,
      transcript: [{ role: "user", text: "done" }],
    });
    const second = await createBrowserVoiceTest({ businessId: business, ...sessionInput });
    assert.notEqual(second.id, first.id);
    assert.equal(second.status, "ACTIVE");
  });

  it("expires a stale active session and allows a new one", async () => {
    const business = `voice-expired-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    extraBusinessIds.push(business);
    await mongoose.model("BrowserVoiceTest").init();
    const staleId = `stale-${business}`;
    const createdAt = new Date(Date.now() - 13 * 60 * 1000);
    await mongoose.connection.collection("browser_voice_tests").insertOne({
      _id: staleId as never,
      businessId: business,
      userId: "user-1",
      agentId: "agent-1",
      agentName: "Admissions",
      language: "HINGLISH",
      status: "ACTIVE",
      transcript: [],
      durationSeconds: null,
      errorMessage: null,
      startedAt: createdAt,
      endedAt: null,
      createdAt,
      updatedAt: createdAt,
    });
    const fresh = await createBrowserVoiceTest({ businessId: business, ...sessionInput });
    const stale = await mongoose.connection.collection("browser_voice_tests").findOne({ _id: staleId as never });
    assert.equal(stale?.status, "EXPIRED");
    assert.equal(fresh.status, "ACTIVE");
    assert.notEqual(fresh.id, staleId);
  });

  it("keeps an active session in one business from blocking another business", async () => {
    const left = `voice-tenant-a-${Date.now()}`;
    const right = `voice-tenant-b-${Date.now()}`;
    extraBusinessIds.push(left, right);
    const first = await createBrowserVoiceTest({ businessId: left, ...sessionInput });
    const second = await createBrowserVoiceTest({ businessId: right, ...sessionInput });
    assert.equal(first.status, "ACTIVE");
    assert.equal(second.status, "ACTIVE");
    await assert.rejects(
      () => createBrowserVoiceTest({ businessId: left, ...sessionInput }),
      (error: unknown) => error instanceof ApiError && error.status === 409,
    );
  });
});
