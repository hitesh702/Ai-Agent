import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { GET as monitoringRoute } from "@/app/api/monitoring/route";
import { GET as preflightRoute } from "@/app/api/ops/preflight/route";
import { GET as statusRoute } from "@/app/api/ops/status/route";
import { POST as retentionRoute } from "@/app/api/privacy/retention/run/route";
import { hasValidCronSecret } from "@/lib/api/http";
import { configuredOpsMonitoringSecret, hasValidOpsMonitoringSecret } from "@/lib/security/monitoring-secret";
import { alertOnOperationalStatus, selectOperationalAlerts, type OperationalStatus } from "@/lib/ops/status";

const OPS = "o".repeat(32);
const CRON = "c".repeat(32);
const AUTH = "a".repeat(32);
const ENV_NAMES = ["CRON_SECRET", "AUTH_SECRET", "OPS_MONITORING_SECRET", "ALERT_WEBHOOK_URL"] as const;
const saved = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const name of ENV_NAMES) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function useDistinctSecrets() {
  process.env.CRON_SECRET = CRON;
  process.env.AUTH_SECRET = AUTH;
  process.env.OPS_MONITORING_SECRET = OPS;
  delete process.env.ALERT_WEBHOOK_URL;
}

function request(path: string, headers: HeadersInit = {}, method = "GET") {
  return new Request(`http://localhost${path}`, { method, headers });
}

const healthy: OperationalStatus = {
  application: "up",
  database: "up",
  signals: { smtp: 0, razorpay_webhook: 0, vapi: 0, cron: 0 },
  failedCampaigns: 0,
  stuckFollowUps: 0,
  pendingOptOuts: 0,
  exhaustedRecordingDeletions: 0,
  failedCallsLastDay: 0,
};

describe("OPS_MONITORING_SECRET", () => {
  it("fails closed when the secret is missing, short, blank, or reused", () => {
    useDistinctSecrets();
    delete process.env.OPS_MONITORING_SECRET;
    assert.equal(configuredOpsMonitoringSecret(), null);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": OPS })), false);

    process.env.OPS_MONITORING_SECRET = "   ";
    assert.equal(configuredOpsMonitoringSecret(), null);
    process.env.OPS_MONITORING_SECRET = "o".repeat(31);
    assert.equal(configuredOpsMonitoringSecret(), null);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": "o".repeat(31) })), false);

    process.env.OPS_MONITORING_SECRET = CRON;
    assert.equal(configuredOpsMonitoringSecret(), null);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": CRON })), false);
    process.env.OPS_MONITORING_SECRET = AUTH;
    assert.equal(configuredOpsMonitoringSecret(), null);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": AUTH })), false);
  });

  it("accepts only the exact x-ops-secret header", () => {
    useDistinctSecrets();
    process.env.OPS_MONITORING_SECRET = `  ${OPS}  `;
    assert.equal(configuredOpsMonitoringSecret(), OPS);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": OPS })), true);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status")), false);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": "" })), false);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": `${OPS}x` })), false);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": `${OPS.slice(0, -1)}x` })), false);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": OPS.slice(0, 8) })), false);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-cron-secret": OPS })), false);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": CRON })), false);
  });

  it("does not let either secret satisfy the other header", () => {
    useDistinctSecrets();
    assert.equal(hasValidCronSecret(request("/api/campaigns/process", { "x-cron-secret": CRON }, "POST")), true);
    assert.equal(hasValidCronSecret(request("/api/campaigns/process", { "x-cron-secret": OPS }, "POST")), false);
    assert.equal(hasValidCronSecret(request("/api/campaigns/process", { "x-ops-secret": OPS }, "POST")), false);
    assert.equal(hasValidCronSecret(request("/api/campaigns/process", { "x-ops-secret": CRON }, "POST")), false);
    assert.equal(
      hasValidCronSecret(request("/api/campaigns/process", { "x-cron-secret": CRON, "x-ops-secret": OPS }, "POST")),
      true,
    );

    process.env.OPS_MONITORING_SECRET = CRON;
    assert.equal(hasValidCronSecret(request("/api/campaigns/process", { "x-cron-secret": CRON }, "POST")), true);
    assert.equal(hasValidOpsMonitoringSecret(request("/api/ops/status", { "x-ops-secret": CRON })), false);
  });

  it("requires production boot to reject a missing or reused monitoring secret", () => {
    const source = readFileSync("instrumentation.ts", "utf8");
    const check = source.indexOf("if (!configuredOpsMonitoringSecret())");
    const message = source.indexOf(
      "OPS_MONITORING_SECRET must be set to at least 32 characters and must differ from CRON_SECRET and AUTH_SECRET in production",
    );
    assert.ok(check > 0);
    assert.ok(message > check);
  });
});

describe("operations status authentication", () => {
  it("returns 401 before counts or alerts when the monitoring secret is absent or wrong", async () => {
    useDistinctSecrets();
    let fetched = false;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetched = true;
      return new Response("sent");
    }) as typeof fetch;
    try {
      const rejected: HeadersInit[] = [
        {},
        { "x-ops-secret": CRON },
        { "x-cron-secret": OPS },
        { "x-cron-secret": CRON },
        { "x-ops-secret": `${OPS.slice(0, -1)}x` },
      ];
      for (const headers of rejected) {
        const response = await statusRoute(request("/api/ops/status", headers));
        const body = await response.json();
        assert.equal(response.status, 401);
        assert.deepEqual(body, { ok: false, error: "Unauthorized" });
        assert.equal(JSON.stringify(body).includes(OPS), false);
        assert.equal(JSON.stringify(body).includes(CRON), false);
      }
      assert.equal(fetched, false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("returns counts only for the monitoring secret and does not send a notification", async () => {
    useDistinctSecrets();
    process.env.ALERT_WEBHOOK_URL = "https://127.0.0.1/latest";
    let fetched = false;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetched = true;
      return new Response("sent");
    }) as typeof fetch;
    try {
      const response = await statusRoute(request("/api/ops/status", { "x-ops-secret": OPS }));
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.data.application, "up");
      assert.equal(body.data.database, "down");
      assert.equal(body.data.failedCampaigns, 0);
      assert.equal(body.data.alerts.some((alert: { name: string; delivered: boolean }) => alert.name === "database" && alert.delivered === false), true);
      const encoded = JSON.stringify(body);
      assert.equal(encoded.includes(OPS), false);
      assert.equal(encoded.includes(CRON), false);
      assert.equal(encoded.includes(AUTH), false);
      assert.equal(fetched, false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("keeps alert summaries to counts and sends nothing when the service is healthy", async () => {
    useDistinctSecrets();
    assert.deepEqual(selectOperationalAlerts(healthy), []);
    assert.deepEqual(await alertOnOperationalStatus(healthy), []);

    const degraded: OperationalStatus = {
      ...healthy,
      database: "down",
      signals: { smtp: 2, razorpay_webhook: 1, vapi: 3, cron: 4 },
      failedCampaigns: 5,
      stuckFollowUps: 6,
      pendingOptOuts: 7,
      exhaustedRecordingDeletions: 8,
      failedCallsLastDay: 9,
    };
    const alerts = selectOperationalAlerts(degraded);
    const encoded = JSON.stringify(alerts);
    assert.match(encoded, /observed_email_failures=2/);
    assert.match(encoded, /failed_campaigns=5/);
    assert.match(encoded, /stuck_followups=6/);
    assert.equal(encoded.includes(OPS), false);
    assert.equal(encoded.includes("mongodb"), false);
    assert.equal(encoded.includes("@"), false);
  });
});

describe("monitoring secret privilege isolation", () => {
  it("leaves the public health route unauthenticated", async () => {
    const source = readFileSync("app/api/monitoring/route.ts", "utf8");
    assert.equal(source.includes("OPS_MONITORING_SECRET"), false);
    assert.equal(source.includes("hasValidOpsMonitoringSecret"), false);
    assert.equal(source.includes("hasValidCronSecret"), false);
    assert.equal(source.includes("x-ops-secret"), false);

    const response = await monitoringRoute(request("/api/monitoring"));
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.application, "up");
    assert.equal(body.database, "down");
    assert.equal(JSON.stringify(body).includes("Unauthorized"), false);
  });

  it("checks the status secret before any collection or alert", () => {
    const source = readFileSync("app/api/ops/status/route.ts", "utf8");
    const gate = source.indexOf("if (!hasValidOpsMonitoringSecret(request))");
    assert.ok(gate > 0);
    assert.ok(source.indexOf("collectOperationalStatus()") > gate);
    assert.ok(source.indexOf("alertOnOperationalStatus(") > gate);
    assert.equal(source.includes("hasValidCronSecret"), false);
  });

  it("does not authorize scheduler or preflight routes", async () => {
    useDistinctSecrets();
    const privileged = [
      ["app/api/campaigns/process/route.ts", /processRunningCampaigns\(/],
      ["app/api/followups/process/route.ts", /processDueFollowUps\(/],
      ["app/api/privacy/opt-outs/reconcile/route.ts", /reconcilePendingOptOuts\(/],
      ["app/api/privacy/recording-deletions/reconcile/route.ts", /reconcileRecordingDeletions\(/],
      ["app/api/privacy/retention/run/route.ts", /runScheduledRetention\(/],
      ["app/api/ops/preflight/route.ts", /runIndexPreflight\(/],
    ] as const;
    for (const [file, job] of privileged) {
      const source = readFileSync(file, "utf8");
      const gate = source.indexOf("hasValidCronSecret(request)");
      const found = job.exec(source);
      assert.ok(gate > 0, file);
      assert.ok(found !== null && found.index > gate, file);
      assert.equal(source.includes("hasValidOpsMonitoringSecret"), false, file);
      assert.equal(source.includes("OPS_MONITORING_SECRET"), false, file);
      assert.equal(source.includes("x-ops-secret"), false, file);
    }

    const headers = { "x-ops-secret": OPS, "x-cron-secret": OPS };
    const retention = await retentionRoute(request("/api/privacy/retention/run", headers, "POST"));
    const preflight = await preflightRoute(request("/api/ops/preflight", headers));
    assert.equal(retention.status, 401);
    assert.equal(preflight.status, 401);
    assert.deepEqual(await retention.json(), { ok: false, error: "Unauthorized" });
    assert.deepEqual(await preflight.json(), { ok: false, error: "Unauthorized" });
  });
});
