/**
 * Durable alert claims against disposable MongoDB. External providers are mocked.
 */
import "@/lib/testing/require-launcher";
import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import mongoose from "mongoose";
import { connectMongoDB } from "@/lib/mongodb";
import { deliverConfiguredAlert } from "@/lib/ops/alerts";
import { telegramAlertContent, type TelegramAlertText } from "@/lib/ops/telegram";
import type { OperationalStatus } from "@/lib/ops/status";

const prefix = `d${Date.now()}`;
const TOKEN = `123456:${"B".repeat(35)}`;
const CHAT = "123456789";
const env = process.env as Record<string, string | undefined>;
const saved = {
  TELEGRAM_ALERTS_ENABLED: env.TELEGRAM_ALERTS_ENABLED,
  TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID: env.TELEGRAM_CHAT_ID,
  ALERT_WEBHOOK_URL: env.ALERT_WEBHOOK_URL,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
}

function enableTelegram() {
  env.TELEGRAM_ALERTS_ENABLED = "true";
  env.TELEGRAM_BOT_TOKEN = TOKEN;
  env.TELEGRAM_CHAT_ID = CHAT;
  delete env.ALERT_WEBHOOK_URL;
}

function text(name: string): TelegramAlertText {
  const status: OperationalStatus = {
    application: "up",
    database: "up",
    signals: { smtp: 1, razorpay_webhook: 0, vapi: 0, cron: 1 },
    failedCampaigns: 0,
    stuckFollowUps: 0,
    pendingOptOuts: 0,
    exhaustedRecordingDeletions: 0,
    failedCallsLastDay: 0,
  };
  return telegramAlertContent(name, status, new Date("2026-12-17T09:44:00.000Z"));
}

type ClaimDocument = {
  _id: string;
  claimId: string;
  claimUntil: Date | null;
  cooldownUntil: Date | null;
  outcome: string;
};

type ClaimCollection = {
  deleteMany(filter: { _id: { $regex: string } }): Promise<unknown>;
  findOne(filter: { _id: string }): Promise<ClaimDocument | null>;
  insertOne(doc: ClaimDocument): Promise<unknown>;
};

async function claims(): Promise<ClaimCollection> {
  await connectMongoDB();
  return mongoose.connection.collection("ops_alert_claims") as unknown as ClaimCollection;
}

afterEach(() => {
  restoreEnv();
});

after(async () => {
  const collection = await claims();
  await collection.deleteMany({ _id: { $regex: `^${prefix}` } });
});

describe("durable operational alert claims", { concurrency: false }, () => {
  it("allows one sender across instances and keeps the cooldown after a new read", async () => {
    enableTelegram();
    const name = `${prefix}-cron`;
    const now = new Date("2026-12-17T09:44:00.000Z");
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ ok: true, result: { message_id: 11 } }), { status: 200 });
    }) as typeof fetch;
    const input = {
      name,
      summary: "cron_failures=1",
      text: text(name),
      now,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    };
    const [left, right] = await Promise.all([deliverConfiguredAlert(input), deliverConfiguredAlert(input)]);
    assert.deepEqual([left, right].map((result) => result.delivered).sort(), [false, true]);
    assert.equal(calls, 1);
    const stored = await (await claims()).findOne({ _id: name });
    assert.equal(stored?.outcome, "accepted");
    assert.ok(stored?.cooldownUntil instanceof Date);
    assert.ok(stored.cooldownUntil.getTime() - now.getTime() >= 14 * 60 * 1000);

    const restarted = await deliverConfiguredAlert({
      ...input,
      now: new Date(now.getTime() + 5 * 60 * 1000),
    });
    assert.deepEqual(restarted, { delivered: false, reason: "suppressed" });
    assert.equal(calls, 1);

    const later = await deliverConfiguredAlert({
      ...input,
      now: new Date(now.getTime() + 16 * 60 * 1000),
    });
    assert.deepEqual(later, { delivered: true });
    assert.equal(calls, 2);
  });

  it("takes over a claim left by a crashed sender", async () => {
    enableTelegram();
    const name = `${prefix}-stale`;
    const now = new Date("2026-12-17T09:44:00.000Z");
    await (await claims()).insertOne({
      _id: name,
      claimId: "crashed",
      claimUntil: new Date(now.getTime() - 1000),
      cooldownUntil: null,
      outcome: "claimed",
    });
    let calls = 0;
    const result = await deliverConfiguredAlert({
      name,
      summary: "cron_failures=1",
      text: text(name),
      now,
      fetchImpl: (async () => {
        calls += 1;
        return new Response(JSON.stringify({ ok: true, result: { message_id: 12 } }), { status: 200 });
      }) as typeof fetch,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(result, { delivered: true });
    assert.equal(calls, 1);
  });

  it("keeps an ambiguous Telegram timeout off the webhook", async () => {
    enableTelegram();
    const name = `${prefix}-timeout`;
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      calls.push(String(url));
      const failure = new Error("timeout");
      failure.name = "TimeoutError";
      throw failure;
    }) as typeof fetch;
    const now = new Date("2026-12-17T09:44:00.000Z");
    const result = await deliverConfiguredAlert({
      name,
      summary: "cron_failures=1",
      text: text(name),
      now,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(result, { delivered: false, reason: "ambiguous" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.startsWith("https://api.telegram.org/bot"), true);
    assert.equal(calls[0]?.includes("alerts.example"), false);
    const stored = await (await claims()).findOne({ _id: name });
    assert.equal(stored?.outcome, "ambiguous");
    const again = await deliverConfiguredAlert({
      name,
      summary: "cron_failures=1",
      text: text(name),
      now: new Date(now.getTime() + 60_000),
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(again, { delivered: false, reason: "suppressed" });
    assert.equal(calls.length, 1);
  });

  it("uses the webhook once when Telegram definitively rejects the token", async () => {
    enableTelegram();
    const name = `${prefix}-rejected`;
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      calls.push(String(url));
      if (String(url).includes("api.telegram.org")) {
        return new Response(JSON.stringify({ ok: false, description: "unauthorized" }), { status: 401 });
      }
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const now = new Date("2026-12-17T09:44:00.000Z");
    const result = await deliverConfiguredAlert({
      name,
      summary: "observed_email_failures=2",
      text: text(name),
      now,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(result, { delivered: true });
    assert.equal(calls.length, 2);
    assert.equal(calls[1], "https://alerts.example/hook");
    const stored = await (await claims()).findOne({ _id: name });
    assert.equal(stored?.outcome, "rejected");
  });

  it("keeps the generic webhook when Telegram is disabled", async () => {
    env.TELEGRAM_ALERTS_ENABLED = "false";
    env.TELEGRAM_BOT_TOKEN = TOKEN;
    env.TELEGRAM_CHAT_ID = CHAT;
    const name = `${prefix}-webhook`;
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push(String(url));
      assert.match(String(init?.body), /observed_email_failures=4/);
      assert.equal(String(init?.body).includes(TOKEN), false);
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const now = new Date("2026-12-17T09:44:00.000Z");
    const result = await deliverConfiguredAlert({
      name,
      summary: "observed_email_failures=4",
      text: text(name),
      now,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(result, { delivered: true });
    assert.deepEqual(calls, ["https://alerts.example/hook"]);
    const repeat = await deliverConfiguredAlert({
      name,
      summary: "observed_email_failures=4",
      text: text(name),
      now: new Date(now.getTime() + 60_000),
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(repeat, { delivered: false, reason: "suppressed" });
    assert.equal(calls.length, 1);
  });
});
