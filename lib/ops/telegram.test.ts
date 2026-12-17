/**
 * Telegram operational alerts without a network connection and without MongoDB.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, it } from "node:test";
import { createMemoryAlertCoordinator } from "@/lib/ops/alert-claim";
import { deliverAlert, deliverConfiguredAlert } from "@/lib/ops/alerts";
import { alertOnOperationalStatus, type OperationalStatus } from "@/lib/ops/status";
import {
  buildTelegramAlertText,
  postTelegramMessage,
  productionTelegramConfigurationError,
  telegramAlertContent,
  telegramIpv4Runtime,
  type TelegramIpv4RequestOptions,
} from "@/lib/ops/telegram";
import { register } from "../../instrumentation";

const KEYS = [
  "TELEGRAM_ALERTS_ENABLED",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "ALERT_WEBHOOK_URL",
  "APP_URL",
  "NODE_ENV",
  "NEXT_RUNTIME",
  "NEXT_PHASE",
  "RAZORPAY_DIAGNOSTICS",
  "RAZORPAY_ENV",
  "RAZORPAY_KEY_ID",
  "AUTH_SECRET",
  "SUPPRESSION_HMAC_SECRET",
  "VAPI_WEBHOOK_SECRET",
  "CRON_SECRET",
  "OPS_MONITORING_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "RAZORPAY_KEY_SECRET",
  "MONGODB_URI",
  "EMAIL_PROVIDER",
  "SMTP_HOST",
  "SMTP_USER",
  "SMTP_PASS",
  "EMAIL_FROM",
] as const;

const env = process.env as Record<string, string | undefined>;
const saved = Object.fromEntries(KEYS.map((key) => [key, env[key]])) as Record<
  (typeof KEYS)[number],
  string | undefined
>;
const savedFetch = globalThis.fetch;
const savedIpv4Request = telegramIpv4Runtime.request;
const TOKEN = `123456:${"A".repeat(35)}`;
const CHAT = "123456789";

function restoreEnv() {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  globalThis.fetch = savedFetch;
  telegramIpv4Runtime.request = savedIpv4Request;
}

function enableTelegram() {
  env.TELEGRAM_ALERTS_ENABLED = "true";
  env.TELEGRAM_BOT_TOKEN = TOKEN;
  env.TELEGRAM_CHAT_ID = CHAT;
  env.APP_URL = "https://smartcall.in";
  env.NODE_ENV = "production";
}

function textFor(name: string, count: number) {
  const status = emptyStatus();
  if (name === "database") status.database = "down";
  if (name === "smtp") status.signals.smtp = count;
  return telegramAlertContent(name, status, new Date("2026-12-17T09:44:00.000Z"));
}

function emptyStatus(): OperationalStatus {
  return {
    application: "up",
    database: "up",
    signals: { smtp: 0, razorpay_webhook: 0, vapi: 0, cron: 0 },
    failedCampaigns: 0,
    stuckFollowUps: 0,
    pendingOptOuts: 0,
    exhaustedRecordingDeletions: 0,
    failedCallsLastDay: 0,
  };
}

afterEach(() => {
  restoreEnv();
});

describe("Telegram operational alerts", { concurrency: false }, () => {
  it("accepts one Telegram message and does not also call the webhook", async () => {
    enableTelegram();
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body) });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 41 } }), { status: 200 });
    }) as typeof fetch;
    const result = await deliverConfiguredAlert({
      name: "smtp",
      summary: "smtp_failures=2 asha@example.com",
      text: textFor("smtp", 2),
      now: new Date("2026-12-17T09:44:00.000Z"),
      store: new Map(),
      coordinator: createMemoryAlertCoordinator(),
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(result, { delivered: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    const body = JSON.parse(calls[0]?.body ?? "{}") as { chat_id?: string; text?: string };
    assert.equal(body.chat_id, CHAT);
    assert.match(body.text ?? "", /Smartcall Production Alert/);
    assert.match(body.text ?? "", /Environment: production/);
    assert.match(body.text ?? "", /Severity: warning/);
    assert.match(body.text ?? "", /Service: Email delivery/);
    assert.match(body.text ?? "", /Failure count: 2/);
    assert.match(body.text ?? "", /Asia\/Kolkata/);
    assert.match(body.text ?? "", /Website: https:\/\/smartcall\.in/);
    assert.equal((body.text ?? "").includes("asha@example.com"), false);
    assert.equal((body.text ?? "").includes(TOKEN), false);
  });

  it("stays disabled unless TELEGRAM_ALERTS_ENABLED is exactly true", async () => {
    env.TELEGRAM_ALERTS_ENABLED = "false";
    env.TELEGRAM_BOT_TOKEN = TOKEN;
    env.TELEGRAM_CHAT_ID = CHAT;
    let called = false;
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      called = true;
      assert.equal(String(url), "https://alerts.example/hook");
      assert.match(String(init?.body), /smtp_failures=2/);
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const result = await deliverConfiguredAlert({
      name: "smtp-disabled",
      summary: "smtp_failures=2",
      text: textFor("smtp", 2),
      store: new Map(),
      coordinator: createMemoryAlertCoordinator(),
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(result, { delivered: true });
    assert.equal(called, true);
    assert.equal(productionTelegramConfigurationError({ TELEGRAM_ALERTS_ENABLED: "false" }), null);
  });

  it("does not call Telegram when the token or chat id is missing or invalid", async () => {
    env.TELEGRAM_ALERTS_ENABLED = "true";
    delete env.TELEGRAM_BOT_TOKEN;
    delete env.TELEGRAM_CHAT_ID;
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      calls.push(String(url));
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const warnings: unknown[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      const missing = await deliverConfiguredAlert({
        name: "smtp-missing",
        summary: "smtp_failures=1",
        text: textFor("smtp", 1),
        store: new Map(),
        coordinator: createMemoryAlertCoordinator(),
        fetchImpl,
        webhookUrl: null,
      });
      assert.deepEqual(missing, { delivered: false, reason: "not_configured" });
      env.TELEGRAM_BOT_TOKEN = "not-a-token";
      env.TELEGRAM_CHAT_ID = "abc";
      const invalid = await postTelegramMessage("Smartcall Production Alert", process.env, fetchImpl);
      assert.deepEqual(invalid, { ok: false, category: "configuration" });
      assert.equal(calls.length, 0);
      const logged = JSON.stringify(warnings);
      assert.equal(logged.includes("not-a-token"), false);
      assert.match(productionTelegramConfigurationError(process.env) ?? "", /TELEGRAM_BOT_TOKEN/);
    } finally {
      console.warn = warn;
    }
  });

  it("classifies an invalid bot token and an invalid chat without retrying or leaking the token", async () => {
    enableTelegram();
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      calls.push(String(url));
      const status = calls.length === 1 ? 401 : 400;
      return new Response(JSON.stringify({ ok: false, description: `bad ${TOKEN} chat ${CHAT}` }), { status });
    }) as typeof fetch;
    const warnings: unknown[] = [];
    const errors: unknown[] = [];
    const warn = console.warn;
    const error = console.error;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    try {
      const rejected = await deliverConfiguredAlert({
        name: "smtp-auth",
        summary: "smtp_failures=1",
        text: textFor("smtp", 1),
        store: new Map(),
        coordinator: createMemoryAlertCoordinator(),
        fetchImpl,
        webhookUrl: null,
      });
      assert.deepEqual(rejected, { delivered: false, reason: "not_configured" });
      env.TELEGRAM_CHAT_ID = "12";
      const chat = await postTelegramMessage("hello", process.env, fetchImpl);
      assert.deepEqual(chat, { ok: false, category: "configuration" });
      assert.equal(calls.length, 1);
      const logged = JSON.stringify({ warnings, errors });
      assert.equal(logged.includes(TOKEN), false);
      assert.equal(logged.includes(CHAT), false);
      assert.match(logged, /authentication/);
    } finally {
      console.warn = warn;
      console.error = error;
    }
  });

  it("classifies a network error and a timeout without a second Telegram call", async () => {
    enableTelegram();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      const failure = new Error(`connect ETIMEDOUT ${TOKEN}`);
      failure.name = calls === 1 ? "TypeError" : "TimeoutError";
      throw failure;
    }) as typeof fetch;
    const network = await deliverConfiguredAlert({
      name: "network-alert",
      summary: "database down",
      text: textFor("database", 1),
      store: new Map(),
      coordinator: createMemoryAlertCoordinator(),
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(network, { delivered: false, reason: "ambiguous" });
    const timedOut = await postTelegramMessage("hello", process.env, fetchImpl);
    assert.deepEqual(timedOut, { ok: false, category: "timeout", code: "ETIMEDOUT" });
    assert.equal(calls, 2);
  });

  it("handles Telegram rate limiting with one attempt and can still use the webhook", async () => {
    enableTelegram();
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push(String(url));
      if (String(url).includes("api.telegram.org")) {
        return new Response(JSON.stringify({ ok: false, description: "Too Many Requests" }), {
          status: 429,
          headers: { "retry-after": "30" },
        });
      }
      assert.match(String(init?.body), /"name":"smtp-rate"/);
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const result = await deliverConfiguredAlert({
      name: "smtp-rate",
      summary: "smtp_failures=4",
      text: textFor("smtp", 4),
      store: new Map(),
      coordinator: createMemoryAlertCoordinator(),
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(result, { delivered: true });
    assert.equal(calls.length, 2);
    assert.equal(calls.filter((url) => url.includes("api.telegram.org")).length, 1);
  });

  it("suppresses a repeated alert inside 15 minutes and a concurrent caller", async () => {
    enableTelegram();
    let calls = 0;
    let release: (response: Response) => void = () => {};
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetchImpl = (async () => {
      calls += 1;
      return gate;
    }) as typeof fetch;
    const store = new Map<string, number>();
    const coordinator = createMemoryAlertCoordinator();
    const input = {
      name: "concurrent-alert",
      summary: "cron_failures=1",
      text: textFor("cron", 1),
      now: new Date("2026-12-17T09:44:00.000Z"),
      store,
      coordinator,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    };
    const first = deliverConfiguredAlert(input);
    const second = deliverConfiguredAlert(input);
    release(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.deepEqual(firstResult, { delivered: true });
    assert.deepEqual(secondResult, { delivered: false, reason: "suppressed" });
    const later = await deliverConfiguredAlert({
      ...input,
      now: new Date("2026-12-17T09:50:00.000Z"),
    });
    assert.deepEqual(later, { delivered: false, reason: "suppressed" });
    assert.equal(calls, 1);
  });

  it("keeps customer data and credentials out of the Telegram text", () => {
    const text = buildTelegramAlertText({
      severity: "critical",
      service: "Database",
      count: 1,
      action: "Check that this process can reach the production database. If the process is offline, it cannot send this alert.",
      now: new Date("2026-12-17T09:44:00.000Z"),
      environment: "production",
      website: "https://smartcall.in",
    });
    assert.equal(text.includes("asha@example.com"), false);
    assert.equal(text.includes("9876543210"), false);
    assert.equal(text.includes(TOKEN), false);
    assert.equal(text.includes("transcript"), false);
    const poisoned = telegramAlertContent("smtp", {
      ...emptyStatus(),
      signals: { smtp: 3, razorpay_webhook: 0, vapi: 0, cron: 0 },
    }, new Date("2026-12-17T09:44:00.000Z"));
    const rendered = buildTelegramAlertText(poisoned);
    assert.equal(rendered.includes("@"), false);
    assert.match(rendered, /Failure count: 3/);
    assert.match(rendered, /observed email delivery failures/);
    assert.match(rendered, /not by itself a new Resend failure/);
  });

  it("lets one of two instances send, then keeps the cooldown after a restart", async () => {
    enableTelegram();
    const shared = new Map();
    const firstInstance = createMemoryAlertCoordinator(shared);
    const restarted = createMemoryAlertCoordinator(shared);
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200 });
    }) as typeof fetch;
    const now = new Date("2026-12-17T09:44:00.000Z");
    const input = {
      name: "cron",
      summary: "cron_failures=1",
      text: textFor("cron", 1),
      now,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    };
    const [left, right] = await Promise.all([
      deliverConfiguredAlert({ ...input, coordinator: firstInstance }),
      deliverConfiguredAlert({ ...input, coordinator: firstInstance }),
    ]);
    assert.deepEqual([left.delivered, right.delivered].sort(), [false, true]);
    assert.equal(calls, 1);
    const afterRestart = await deliverConfiguredAlert({
      ...input,
      coordinator: restarted,
      now: new Date("2026-12-17T09:50:00.000Z"),
    });
    assert.deepEqual(afterRestart, { delivered: false, reason: "suppressed" });
    assert.equal(calls, 1);
  });

  it("allows a new send after the claim expires without a recorded outcome", async () => {
    enableTelegram();
    const coordinator = createMemoryAlertCoordinator();
    let release: (response: Response) => void = () => {};
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return gate;
    }) as typeof fetch;
    const now = new Date("2026-12-17T09:44:00.000Z");
    const input = {
      name: "vapi",
      summary: "provider_signals=1 failed_calls=0",
      text: textFor("vapi", 1),
      now,
      coordinator,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    };
    const stalled = deliverConfiguredAlert(input);
    await Promise.resolve();
    const row = coordinator.rows.get("vapi");
    assert.ok(row);
    row.claimUntil = now.getTime() - 1;
    const recovered = deliverConfiguredAlert({
      ...input,
      fetchImpl: (async () => {
        calls += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });
    const recoveredResult = await recovered;
    release(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await stalled;
    assert.deepEqual(recoveredResult, { delivered: true });
    assert.equal(calls, 2);
  });

  it("does not call the webhook after an ambiguous Telegram outcome", async () => {
    enableTelegram();
    const coordinator = createMemoryAlertCoordinator();
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      calls.push(String(url));
      const failure = new Error("timeout");
      failure.name = "TimeoutError";
      throw failure;
    }) as typeof fetch;
    const now = new Date("2026-12-17T09:44:00.000Z");
    const result = await deliverConfiguredAlert({
      name: "campaigns",
      summary: "failed_campaigns=1",
      text: textFor("campaigns", 1),
      now,
      coordinator,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(result, { delivered: false, reason: "ambiguous" });
    assert.deepEqual(calls, [`https://api.telegram.org/bot${TOKEN}/sendMessage`]);
    const again = await deliverConfiguredAlert({
      name: "campaigns",
      summary: "failed_campaigns=1",
      text: textFor("campaigns", 1),
      now: new Date("2026-12-17T09:50:00.000Z"),
      coordinator,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(again, { delivered: false, reason: "suppressed" });
    assert.equal(calls.length, 1);
  });

  it("uses a process-local emergency cooldown only for database-down when claims are unavailable", async () => {
    enableTelegram();
    const unavailable = {
      async claim() {
        return { ok: false as const, reason: "unavailable" as const };
      },
      async complete() {},
    };
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ ok: true, result: { message_id: 9 } }), { status: 200 });
    }) as typeof fetch;
    const now = new Date("2026-12-17T09:44:00.000Z");
    const emergencyStore = new Map<string, number>();
    const otherInstance = new Map<string, number>();
    const database = await deliverConfiguredAlert({
      name: "database",
      summary: "database down",
      text: textFor("database", 1),
      now,
      coordinator: unavailable,
      emergencyStore,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    const repeat = await deliverConfiguredAlert({
      name: "database",
      summary: "database down",
      text: textFor("database", 1),
      now: new Date("2026-12-17T09:50:00.000Z"),
      coordinator: unavailable,
      emergencyStore,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    const secondProcess = await deliverConfiguredAlert({
      name: "database",
      summary: "database down",
      text: textFor("database", 1),
      now,
      coordinator: unavailable,
      emergencyStore: otherInstance,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    const other = await deliverConfiguredAlert({
      name: "cron",
      summary: "cron_failures=1",
      text: textFor("cron", 1),
      now,
      coordinator: unavailable,
      emergencyStore,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(database, { delivered: true });
    assert.deepEqual(repeat, { delivered: false, reason: "suppressed" });
    assert.deepEqual(secondProcess, { delivered: true });
    assert.deepEqual(other, { delivered: false, reason: "failed" });
    assert.equal(calls.length, 2);
    assert.equal(calls.every((url) => url.startsWith("https://api.telegram.org/bot")), true);
  });

  it("keeps the generic webhook path and isolates a Telegram failure from database status", async () => {
    delete env.TELEGRAM_ALERTS_ENABLED;
    const webhook = await deliverAlert({
      name: "database",
      summary: "database down",
      webhookUrl: "https://alerts.example/hook",
      store: new Map(),
      fetchImpl: (async (_url, init) => {
        assert.match(String(init?.body), /database down/);
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
    });
    assert.deepEqual(webhook, { delivered: true });

    enableTelegram();
    const status = emptyStatus();
    status.database = "down";
    globalThis.fetch = (async () => new Response("no", { status: 500 })) as typeof fetch;
    const alerts = await alertOnOperationalStatus(status, new Date("2026-12-17T09:44:00.000Z"));
    assert.equal(status.database, "down");
    assert.equal(alerts.some((alert) => alert.name === "database" && alert.delivered === false), true);
  });

  it("fails production startup only when Telegram alerts are enabled with invalid configuration", async () => {
    assert.equal(productionTelegramConfigurationError({}), null);
    env.NEXT_RUNTIME = "nodejs";
    env.NODE_ENV = "production";
    delete env.NEXT_PHASE;
    delete env.RAZORPAY_DIAGNOSTICS;
    delete env.RAZORPAY_ENV;
    delete env.RAZORPAY_KEY_ID;
    env.AUTH_SECRET = "a".repeat(32);
    env.SUPPRESSION_HMAC_SECRET = "s".repeat(32);
    env.VAPI_WEBHOOK_SECRET = "v".repeat(16);
    env.CRON_SECRET = "c".repeat(32);
    env.OPS_MONITORING_SECRET = "o".repeat(32);
    env.RAZORPAY_WEBHOOK_SECRET = "w".repeat(8);
    env.RAZORPAY_KEY_SECRET = "k".repeat(8);
    env.APP_URL = "https://smartcall.in";
    env.MONGODB_URI = "mongodb://127.0.0.1:9/smartcall_production?directConnection=true&serverSelectionTimeoutMS=200";
    env.EMAIL_PROVIDER = "smtp";
    env.SMTP_HOST = "smtp.example.com";
    env.SMTP_USER = "info@smartcall.in";
    env.SMTP_PASS = "test-password";
    env.EMAIL_FROM = "Smartcall <info@smartcall.in>";
    env.TELEGRAM_ALERTS_ENABLED = "true";
    delete env.TELEGRAM_BOT_TOKEN;
    delete env.TELEGRAM_CHAT_ID;
    await assert.rejects(register(), /TELEGRAM_BOT_TOKEN/);
    env.TELEGRAM_ALERTS_ENABLED = "false";
    await register();
  });

  it("sends one explicit IPv4 request and records an allowlisted nested code", async () => {
    enableTelegram();
    const seen: TelegramIpv4RequestOptions[] = [];
    let fetches = 0;
    globalThis.fetch = (async () => {
      fetches += 1;
      throw new Error("default fetch must not run");
    }) as typeof fetch;
    telegramIpv4Runtime.request = ((options, callback) => {
      seen.push(options);
      const request = new EventEmitter() as EventEmitter & { destroy: () => void; end: (body: string) => void };
      request.destroy = () => undefined;
      request.end = () => {
        const incoming = new PassThrough() as PassThrough & { statusCode: number };
        incoming.statusCode = 200;
        callback(incoming as never);
        incoming.end(JSON.stringify({ ok: true, result: { message_id: 9 } }));
      };
      return request;
    }) as typeof telegramIpv4Runtime.request;
    const accepted = await postTelegramMessage("hello", process.env);
    assert.deepEqual(accepted, { ok: true, messageId: 9 });
    assert.equal(seen.length, 1);
    assert.equal(fetches, 0);
    const options = seen[0];
    assert.ok(options);
    assert.equal(options.family, 4);
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.host, "api.telegram.org");
    assert.equal(options.servername, "api.telegram.org");
    assert.equal(options.timeout, 10_000);
    assert.equal(options.method, "POST");
    assert.equal(String(options.path).endsWith("/sendMessage"), true);
    assert.equal(String(options.path).includes(CHAT), false);
    assert.equal("autoSelectFamily" in options, false);

    seen.length = 0;
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (line?: unknown) => {
      warnings.push(String(line));
    };
    telegramIpv4Runtime.request = (() => {
      const request = new EventEmitter() as EventEmitter & { destroy: () => void; end: (body: string) => void };
      request.destroy = () => undefined;
      request.end = () => {
        const nested = new TypeError(`fetch failed ${TOKEN}`);
        nested.cause = new AggregateError([Object.assign(new Error(`no route ${CHAT}`), { code: "ENETUNREACH" })]);
        request.emit("error", nested);
      };
      return request;
    }) as typeof telegramIpv4Runtime.request;
    try {
      const result = await deliverConfiguredAlert({
        name: "ipv4-network",
        summary: "database down",
        text: textFor("database", 1),
        store: new Map(),
        coordinator: createMemoryAlertCoordinator(),
        webhookUrl: "https://alerts.example/hook",
      });
      assert.deepEqual(result, { delivered: false, reason: "ambiguous" });
      assert.equal(fetches, 0);
      const logged = warnings.join("\n");
      assert.match(logged, /"code":"ENETUNREACH"/);
      assert.match(logged, /"category":"network"/);
      assert.equal(logged.includes(TOKEN), false);
      assert.equal(logged.includes(CHAT), false);
      assert.equal(logged.includes("fetch failed"), false);
    } finally {
      console.warn = warn;
    }

    let attempts = 0;
    telegramIpv4Runtime.request = (() => {
      attempts += 1;
      const request = new EventEmitter() as EventEmitter & { destroy: () => void; end: (body: string) => void };
      request.destroy = () => undefined;
      request.end = () => {
        request.emit("timeout");
      };
      return request;
    }) as typeof telegramIpv4Runtime.request;
    const timedOut = await postTelegramMessage("hello", process.env);
    assert.deepEqual(timedOut, { ok: false, category: "timeout", code: "ETIMEDOUT" });
    assert.equal(attempts, 1);
  });
});
