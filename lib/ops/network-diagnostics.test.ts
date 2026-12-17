import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { GET as diagnosticRoute } from "@/app/api/ops/network-diagnostics/route";
import {
  networkDiagnosticRuntime,
  networkDiagnosticsEnabled,
  networkErrorCode,
  resetNetworkDiagnosticGuard,
  runNetworkDiagnostics,
  type NetworkDiagnosticDeps,
} from "@/lib/ops/network-diagnostics";

const OPS = "o".repeat(32);
const env = process.env as Record<string, string | undefined>;
const saved = {
  OPS_MONITORING_SECRET: env.OPS_MONITORING_SECRET,
  CRON_SECRET: env.CRON_SECRET,
  AUTH_SECRET: env.AUTH_SECRET,
  OPS_NETWORK_DIAGNOSTICS_ENABLED: env.OPS_NETWORK_DIAGNOSTICS_ENABLED,
};
const originalDeps = networkDiagnosticRuntime.deps;

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  networkDiagnosticRuntime.deps = originalDeps;
  resetNetworkDiagnosticGuard();
});

function enable() {
  env.OPS_MONITORING_SECRET = OPS;
  env.CRON_SECRET = "c".repeat(32);
  env.AUTH_SECRET = "a".repeat(32);
  env.OPS_NETWORK_DIAGNOSTICS_ENABLED = "true";
}

function request(query = "", headers: HeadersInit = {}) {
  return new Request(`https://smartcall.in/api/ops/network-diagnostics${query}`, { headers });
}

function deps(partial: Partial<NetworkDiagnosticDeps> = {}) {
  const hosts: string[] = [];
  const families: number[] = [];
  const urls: string[] = [];
  const base: NetworkDiagnosticDeps = {
    async resolve4(host) {
      hosts.push(host);
      return ["203.0.113.10"];
    },
    async resolve6(host) {
      hosts.push(host);
      return ["2001:db8::10"];
    },
    async tcp(host, _port, family) {
      hosts.push(host);
      families.push(family);
      if (family === 6) throw Object.assign(new Error("unreachable 2001:db8::10"), { code: "ENETUNREACH" });
    },
    async tls(host) {
      hosts.push(host);
    },
    async httpsStatus(host) {
      hosts.push(host);
      return 302;
    },
    async https4Status(host) {
      hosts.push(host);
      return 200;
    },
    async fetchImpl(input) {
      urls.push(String(input));
      return new Response("secret body", { status: 200 });
    },
  };
  const resolved = { ...base, ...partial, hosts, families, urls };
  return resolved;
}

describe("network diagnostics", () => {
  it("rejects unauthorized requests before any network check", async () => {
    enable();
    let called = false;
    networkDiagnosticRuntime.deps = deps({
      resolve4: async () => {
        called = true;
        return [];
      },
    });
    const missing = await diagnosticRoute(request());
    const wrong = await diagnosticRoute(request("", { "x-ops-secret": "c".repeat(32) }));
    assert.equal(missing.status, 401);
    assert.equal(wrong.status, 401);
    assert.equal(missing.headers.get("cache-control"), "no-store");
    assert.equal(called, false);
    assert.equal(JSON.stringify(await wrong.json()).includes(OPS), false);
  });

  it("stays disabled unless the flag is exactly true", async () => {
    enable();
    env.OPS_NETWORK_DIAGNOSTICS_ENABLED = "false";
    let called = false;
    networkDiagnosticRuntime.deps = deps({
      resolve4: async () => {
        called = true;
        return [];
      },
    });
    const response = await diagnosticRoute(request("?host=evil.example", { "x-ops-secret": OPS }));
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(called, false);
    assert.equal(networkDiagnosticsEnabled({ OPS_NETWORK_DIAGNOSTICS_ENABLED: "false" }), false);
    assert.equal(networkDiagnosticsEnabled({ OPS_NETWORK_DIAGNOSTICS_ENABLED: "true" }), true);
  });

  it("reports fixed hosts, address families, and allowlisted failures without addresses", async () => {
    const probe = deps();
    const report = await runNetworkDiagnostics(probe);
    assert.deepEqual(report.destinations.map((destination) => destination.host), ["api.telegram.org", "api.resend.com"]);
    const telegram = report.destinations[0];
    assert.equal(telegram?.checks.dns4.ok, true);
    assert.equal(telegram?.checks.tcp4.ok, true);
    assert.equal(telegram?.checks.tcp6.ok, false);
    if (telegram?.checks.tcp6.ok === false) assert.equal(telegram.checks.tcp6.code, "ENETUNREACH");
    assert.equal(telegram?.checks.https.ok, true);
    if (telegram?.checks.https.ok) assert.equal(telegram.checks.https.status, 302);
    assert.equal(telegram?.checks.https4.ok, true);
    if (telegram?.checks.https4.ok) assert.equal(telegram.checks.https4.status, 200);
    assert.deepEqual(probe.urls, ["https://api.telegram.org/", "https://api.resend.com/"]);
    assert.equal(probe.hosts.every((host) => host === "api.telegram.org" || host === "api.resend.com"), true);
    assert.equal(probe.families.includes(4), true);
    assert.equal(probe.families.includes(6), true);
    const encoded = JSON.stringify(report);
    assert.equal(encoded.includes("203.0.113.10"), false);
    assert.equal(encoded.includes("2001:db8::10"), false);
    assert.equal(encoded.includes("evil.example"), false);
    assert.equal(encoded.includes("secret body"), false);
    assert.equal(encoded.includes("location"), false);
  });

  it("hides raw errors and bounds a hung connection", async () => {
    const leaked = new Error("redirect mode is set to error https://user:password@evil.example/bot123456:secret");
    leaked.stack = "SECRET_STACK";
    const report = await runNetworkDiagnostics(deps({
      resolve4: async () => {
        throw Object.assign(new Error("mongodb+srv://user:password@cluster.example"), { code: "ENOTFOUND", stack: "SECRET_STACK" });
      },
      fetchImpl: async () => {
        throw leaked;
      },
      tcp: (_host, _port, _family, signal) => new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(Object.assign(new Error("slow"), { code: "ETIMEDOUT" })));
      }),
    }));
    const encoded = JSON.stringify(report);
    assert.equal(report.destinations[0]?.checks.dns4.ok, false);
    if (report.destinations[0]?.checks.dns4.ok === false) assert.equal(report.destinations[0].checks.dns4.code, "ENOTFOUND");
    assert.equal(report.destinations[0]?.checks.fetch.ok, false);
    if (report.destinations[0]?.checks.fetch.ok === false) assert.equal(report.destinations[0].checks.fetch.code, "REDIRECT_REFUSED");
    assert.equal(report.destinations[0]?.checks.tcp4.ok, false);
    if (report.destinations[0]?.checks.tcp4.ok === false) assert.equal(report.destinations[0].checks.tcp4.code, "ETIMEDOUT");
    assert.equal(encoded.includes("password"), false);
    assert.equal(encoded.includes("evil.example"), false);
    assert.equal(encoded.includes("SECRET_STACK"), false);
    assert.equal(encoded.includes("bot123456"), false);
    assert.equal(encoded.includes("mongodb"), false);
    assert.equal(networkErrorCode(Object.assign(new Error("203.0.113.10"), { code: "NO_SUCH_CODE" })), "unlisted");
    const nested = new TypeError("fetch failed 203.0.113.10");
    nested.cause = new AggregateError([Object.assign(new Error("no route 2001:db8::10"), { code: "ENETUNREACH" })]);
    assert.equal(networkErrorCode(nested), "ENETUNREACH");
  });

  it("keeps explicit IPv4 HTTPS on its own timeout and apart from default fetch", async () => {
    const previous = networkDiagnosticRuntime.ipv4HttpsMs;
    networkDiagnosticRuntime.ipv4HttpsMs = 80;
    try {
      const report = await runNetworkDiagnostics(deps({
        fetchImpl: async () => {
          throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("slow"), { code: "ETIMEDOUT" }) });
        },
        https4Status: (_host, _port, signal) => new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { code: "ETIMEDOUT" })));
        }),
      }));
      const telegram = report.destinations[0];
      assert.equal(telegram?.checks.fetch.ok, false);
      if (telegram?.checks.fetch.ok === false) assert.equal(telegram.checks.fetch.code, "ETIMEDOUT");
      assert.equal(telegram?.checks.https4.ok, false);
      if (telegram?.checks.https4.ok === false) {
        assert.equal(telegram.checks.https4.code, "ETIMEDOUT");
        assert.ok(telegram.checks.https4.durationMs >= 70);
        assert.ok(telegram.checks.https4.durationMs < 1_000);
      }
      assert.equal(telegram?.checks.https.ok, true);
    } finally {
      networkDiagnosticRuntime.ipv4HttpsMs = previous;
    }
  });

  it("limits repeated and overlapping authenticated runs", async () => {
    enable();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    networkDiagnosticRuntime.deps = deps({
      resolve4: () => gate.then(() => ["203.0.113.10"]),
    });
    const first = diagnosticRoute(request("", { "x-ops-secret": OPS }));
    const second = await diagnosticRoute(request("?host=169.254.169.254", { "x-ops-secret": OPS }));
    assert.equal(second.status, 429);
    assert.equal(second.headers.get("cache-control"), "no-store");
    release();
    const completed = await first;
    assert.equal(completed.status, 200);
    assert.equal(JSON.stringify(await completed.json()).includes("169.254.169.254"), false);

    networkDiagnosticRuntime.deps = deps();
    resetNetworkDiagnosticGuard();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await diagnosticRoute(request("", { "x-ops-secret": OPS }));
      assert.equal(response.status, 200);
    }
    const limited = await diagnosticRoute(request("", { "x-ops-secret": OPS }));
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "600");
  });

  it("does not read credentials or accept a caller destination", () => {
    const route = readFileSync("app/api/ops/network-diagnostics/route.ts", "utf8");
    const library = readFileSync("lib/ops/network-diagnostics.ts", "utf8");
    const auth = route.indexOf("if (!hasValidOpsMonitoringSecret(request))");
    const enabled = route.indexOf("if (!networkDiagnosticsEnabled())");
    const run = route.indexOf("await runNetworkDiagnostics()");
    assert.ok(auth > 0 && enabled > auth && run > enabled);
    for (const source of [route, library]) {
      assert.equal(source.includes("TELEGRAM_BOT_TOKEN"), false);
      assert.equal(source.includes("TELEGRAM_CHAT_ID"), false);
      assert.equal(source.includes("RESEND_API_KEY"), false);
      assert.equal(source.includes("sendMessage"), false);
      assert.equal(source.includes("mongoose"), false);
      assert.equal(source.includes("rejectUnauthorized: false"), false);
    }
  });
});
