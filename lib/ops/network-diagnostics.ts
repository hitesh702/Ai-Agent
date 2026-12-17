import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { isAllowlistedNetworkCode, networkErrorCode } from "@/lib/ops/network-error";

const CHECK_MS = 3_000;
const IPV4_HTTPS_MS = 10_000;
const OVERALL_MS = 12_000;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_RUNS = 4;

const DESTINATIONS = [
  { host: "api.telegram.org", port: 443 },
  { host: "api.resend.com", port: 443 },
] as const;

type FixedHost = (typeof DESTINATIONS)[number]["host"];

export { networkErrorCode };

export type NetworkCheck =
  | { ok: true; durationMs: number; records?: number; status?: number }
  | { ok: false; durationMs: number; code: string };

export type NetworkDiagnosticReport = {
  deadlineMs: number;
  destinations: Array<{
    host: FixedHost;
    port: 443;
    checks: {
      dns4: NetworkCheck;
      dns6: NetworkCheck;
      tcp4: NetworkCheck;
      tcp6: NetworkCheck;
      tls: NetworkCheck;
      https: NetworkCheck;
      https4: NetworkCheck;
      fetch: NetworkCheck;
    };
  }>;
};

export type NetworkDiagnosticDeps = {
  resolve4: (host: FixedHost) => Promise<readonly string[]>;
  resolve6: (host: FixedHost) => Promise<readonly string[]>;
  tcp: (host: FixedHost, port: 443, family: 4 | 6, signal: AbortSignal) => Promise<void>;
  tls: (host: FixedHost, port: 443, signal: AbortSignal) => Promise<void>;
  httpsStatus: (host: FixedHost, port: 443, signal: AbortSignal) => Promise<number>;
  https4Status: (host: FixedHost, port: 443, signal: AbortSignal) => Promise<number>;
  fetchImpl: typeof fetch;
};

/** Off unless the flag is exactly true. Credentials are not read. */
export function networkDiagnosticsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.OPS_NETWORK_DIAGNOSTICS_ENABLED?.trim().toLowerCase() === "true";
}

const timestamps: number[] = [];
let inFlight = false;

export function claimNetworkDiagnostic(now = Date.now()): "ok" | "busy" | "limited" {
  const fresh = timestamps.filter((time) => now - time < WINDOW_MS);
  timestamps.splice(0, timestamps.length, ...fresh);
  if (inFlight) return "busy";
  if (timestamps.length >= MAX_RUNS) return "limited";
  timestamps.push(now);
  inFlight = true;
  return "ok";
}

export function releaseNetworkDiagnostic(): void {
  inFlight = false;
}

export function resetNetworkDiagnosticGuard(): void {
  timestamps.splice(0, timestamps.length);
  inFlight = false;
}

export const networkDiagnosticRuntime: { deps: NetworkDiagnosticDeps; ipv4HttpsMs: number } = {
  deps: defaultDeps(),
  ipv4HttpsMs: IPV4_HTTPS_MS,
};

export async function runNetworkDiagnostics(deps = networkDiagnosticRuntime.deps): Promise<NetworkDiagnosticReport> {
  const parent = AbortSignal.timeout(OVERALL_MS);
  const destinations = await Promise.all(
    DESTINATIONS.map(async (destination) => {
      const [dns4, dns6, tcp4, tcp6, tlsCheck, httpsCheck, https4Check, fetchCheck] = await Promise.all([
        runCheck(parent, async () => ({ ok: true as const, records: (await deps.resolve4(destination.host)).length })),
        runCheck(parent, async () => ({ ok: true as const, records: (await deps.resolve6(destination.host)).length })),
        runCheck(parent, async (signal) => {
          await deps.tcp(destination.host, destination.port, 4, signal);
          return { ok: true as const };
        }),
        runCheck(parent, async (signal) => {
          await deps.tcp(destination.host, destination.port, 6, signal);
          return { ok: true as const };
        }),
        runCheck(parent, async (signal) => {
          await deps.tls(destination.host, destination.port, signal);
          return { ok: true as const };
        }),
        runCheck(parent, async (signal) => ({
          ok: true as const,
          status: statusCode(await deps.httpsStatus(destination.host, destination.port, signal)),
        })),
        runBoundedCheck(parent, networkDiagnosticRuntime.ipv4HttpsMs, async (signal) => ({
          ok: true as const,
          status: statusCode(await deps.https4Status(destination.host, destination.port, signal)),
        })),
        runCheck(parent, async (signal) => ({
          ok: true as const,
          status: statusCode(await fixedFetch(deps.fetchImpl, destination.host, signal)),
        })),
      ]);
      return {
        host: destination.host,
        port: 443 as const,
        checks: { dns4, dns6, tcp4, tcp6, tls: tlsCheck, https: httpsCheck, https4: https4Check, fetch: fetchCheck },
      };
    }),
  );
  return { deadlineMs: OVERALL_MS, destinations };
}

function defaultDeps(): NetworkDiagnosticDeps {
  return {
    resolve4: (host) => dns.promises.resolve4(host),
    resolve6: (host) => dns.promises.resolve6(host),
    tcp: connectTcp,
    tls: connectTls,
    httpsStatus: (host, port, signal) => requestHttps(host, port, signal, { timeoutMs: CHECK_MS }),
    https4Status: (host, port, signal) =>
      requestHttps(host, port, signal, { family: 4, timeoutMs: networkDiagnosticRuntime.ipv4HttpsMs }),
    fetchImpl: globalThis.fetch,
  };
}

function runCheck(
  parent: AbortSignal,
  work: (signal: AbortSignal) => Promise<{ ok: true; records?: number; status?: number }>,
): Promise<NetworkCheck> {
  return runBoundedCheck(parent, CHECK_MS, work);
}

/**
 * The shared probes use a 3 second budget. Explicit IPv4 HTTPS uses its own
 * budget, up to 10 seconds, so a slow IPv4 handshake is not cut off with them.
 * A failure before that budget keeps the socket's own allowlisted code.
 */
async function runBoundedCheck(
  parent: AbortSignal,
  budgetMs: number,
  work: (signal: AbortSignal) => Promise<{ ok: true; records?: number; status?: number }>,
): Promise<NetworkCheck> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  const onParent = () => controller.abort();
  if (!parent.aborted) parent.addEventListener("abort", onParent, { once: true });
  try {
    if (parent.aborted) return { ok: false, code: "DEADLINE", durationMs: 0 };
    const value = await Promise.race([work(controller.signal), abortResult(controller.signal, parent)]);
    return { ...value, durationMs: elapsed(started) };
  } catch (error) {
    const code = parent.aborted ? "DEADLINE" : controller.signal.aborted ? "ETIMEDOUT" : networkErrorCode(error);
    return { ok: false, code, durationMs: elapsed(started) };
  } finally {
    clearTimeout(timer);
    parent.removeEventListener("abort", onParent);
  }
}

function abortResult(signal: AbortSignal, parent: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const fail = () => reject(Object.assign(new Error("aborted"), { code: parent.aborted ? "DEADLINE" : "ETIMEDOUT" }));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
}

function elapsed(started: number): number {
  return Math.max(0, Math.min(OVERALL_MS, Date.now() - started));
}

function statusCode(status: number): number {
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
}

async function fixedFetch(fetchImpl: typeof fetch, host: FixedHost, signal: AbortSignal): Promise<number> {
  const url = host === "api.telegram.org" ? "https://api.telegram.org/" : "https://api.resend.com/";
  const response = await fetchImpl(url, { method: "GET", redirect: "error", signal });
  await response.body?.cancel().catch(() => undefined);
  return response.status;
}

function connectTcp(host: FixedHost, port: 443, family: 4 | 6, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port, family });
    const finish = (error?: unknown) => {
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    socket.setTimeout(CHECK_MS);
    socket.once("connect", () => finish());
    socket.once("timeout", () => finish(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    socket.once("error", finish);
    signal.addEventListener("abort", () => finish(Object.assign(new Error("aborted"), { code: "ETIMEDOUT" })), { once: true });
  });
}

function connectTls(host: FixedHost, port: 443, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port,
      servername: host,
      rejectUnauthorized: true,
    });
    const finish = (error?: unknown) => {
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    socket.setTimeout(CHECK_MS);
    socket.once("secureConnect", () => {
      if (!socket.authorized) {
        const reason = socket.authorizationError;
        const code = typeof reason === "string" && isAllowlistedNetworkCode(reason) ? reason : "UNABLE_TO_VERIFY_LEAF_SIGNATURE";
        finish(Object.assign(new Error("tls"), { code }));
        return;
      }
      finish();
    });
    socket.once("timeout", () => finish(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    socket.once("error", finish);
    signal.addEventListener("abort", () => finish(Object.assign(new Error("aborted"), { code: "ETIMEDOUT" })), { once: true });
  });
}

function requestHttps(
  host: FixedHost,
  port: 443,
  signal: AbortSignal,
  options: { family?: 4; timeoutMs: number },
): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        host,
        port,
        ...(options.family === 4 ? { family: 4 as const } : {}),
        method: "GET",
        path: "/",
        servername: host,
        rejectUnauthorized: true,
        timeout: options.timeoutMs,
        headers: { accept: "*/*" },
      },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.once("timeout", () => {
      request.destroy();
      reject(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
    });
    request.once("error", reject);
    signal.addEventListener(
      "abort",
      () => {
        request.destroy();
        reject(Object.assign(new Error("aborted"), { code: "ETIMEDOUT" }));
      },
      { once: true },
    );
    request.end();
  });
}

