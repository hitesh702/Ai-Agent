/**
 * Production database-name rules. This module only reads the name from a URI.
 * It does not open a connection.
 *
 * Exact names used by this repo for local, test, or build work are rejected.
 * A name is also rejected when an underscore-separated segment is exactly
 * test, tests, testing, build, or unused. Words that merely contain those
 * letters, such as latest or contest, are allowed.
 */

/** Fresh production database. Not the damaged `callai` database. */
export const PRODUCTION_DATABASE_NAME = "smartcall_production";

/** Parses a MongoDB database path without opening a connection. */
export function databaseNameFromUri(uri: string): string {
  return decodeURIComponent(new URL(uri).pathname.replace(/^\//, "").split("/")[0] ?? "");
}

const BLOCKED_EXACT = new Set([
  "callai",
  "callai_test",
  "callai_build_unused",
  "callai_stage2_test",
  "callai_ci_unused",
]);

const BLOCKED_SEGMENTS = new Set(["test", "tests", "testing", "build", "unused"]);

export function productionDatabaseRefusal(name: string): string | null {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return "The database name is missing.";
  if (BLOCKED_EXACT.has(normalized)) {
    return "Production startup refuses this database name.";
  }
  const segments = normalized.split("_").filter(Boolean);
  if (segments.some((segment) => BLOCKED_SEGMENTS.has(segment))) {
    return "Production startup refuses a test or build database name.";
  }
  return null;
}

/**
 * Production boot accepts only the fresh database. Unsafe names are refused,
 * and any other name is refused so startup cannot fall through to `callai`.
 * This function does not open a connection.
 */
export function productionStartupDatabaseError(name: string): string | null {
  const refusal = productionDatabaseRefusal(name);
  if (refusal) return refusal;
  if (name.trim().toLowerCase() !== PRODUCTION_DATABASE_NAME) {
    return `Production startup requires the database name ${PRODUCTION_DATABASE_NAME}.`;
  }
  return null;
}

const WORKER_DATABASE = /^smartcall_test_[a-f0-9]{24}_w[1-9][0-9]{0,3}$/;
const SMOKE_DATABASE = /^smartcall_runtime_[a-f0-9]{24}$/;

/**
 * Automated tests and local smoke servers may use only a loopback MongoDB.
 * A remote host or the production database name is refused before any connection.
 * This does not apply to production application startup.
 */
export function isolatedRuntimeDatabaseError(uri: string, mode: "worker" | "smoke"): string | null {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return "Isolated runtime requires a local MongoDB URL.";
  }
  if (parsed.protocol !== "mongodb:") return "Isolated runtime refuses a remote database host.";
  if (parsed.hostname !== "127.0.0.1") return "Isolated runtime refuses a remote database host.";
  let name = "";
  try {
    name = databaseNameFromUri(uri);
  } catch {
    return "Isolated runtime requires a local MongoDB URL.";
  }
  if (name.toLowerCase() === PRODUCTION_DATABASE_NAME || name.toLowerCase() === "callai") {
    return "Isolated runtime refuses the production database.";
  }
  const allowed = mode === "smoke" ? SMOKE_DATABASE : WORKER_DATABASE;
  if (!allowed.test(name)) return "Isolated runtime refuses this database name.";
  return null;
}
