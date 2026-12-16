import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deliverAlert, publicAlertUrl } from "./alerts";

describe("operational alerts", () => {
  it("does nothing when no webhook is configured", async () => {
    const result = await deliverAlert({
      name: "database",
      summary: "database down",
      webhookUrl: null,
      store: new Map(),
    });
    assert.deepEqual(result, { delivered: false, reason: "not_configured" });
  });

  it("sends one summary and suppresses a repeat inside 15 minutes", async () => {
    const bodies: string[] = [];
    const store = new Map<string, number>();
    const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const first = await deliverAlert({
      name: "recording_deletions",
      summary: "exhausted=2",
      now: new Date("2026-12-15T00:00:00.000Z"),
      store,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    const second = await deliverAlert({
      name: "recording_deletions",
      summary: "exhausted=3",
      now: new Date("2026-12-15T00:05:00.000Z"),
      store,
      fetchImpl,
      webhookUrl: "https://alerts.example/hook",
    });
    assert.deepEqual(first, { delivered: true });
    assert.deepEqual(second, { delivered: false, reason: "suppressed" });
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0]?.includes("password"), false);
    assert.match(bodies[0] ?? "", /exhausted=2/);
  });

  it("does not call a private or non-https webhook", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    assert.equal(publicAlertUrl("http://127.0.0.1/latest/meta-data"), null);
    assert.equal(publicAlertUrl("https://user:secret@alerts.example/hook"), null);
    const result = await deliverAlert({
      name: "database",
      summary: "database down",
      webhookUrl: "https://169.254.169.254/latest",
      fetchImpl,
      store: new Map(),
    });
    assert.deepEqual(result, { delivered: false, reason: "not_configured" });
    assert.equal(called, false);
  });
});
