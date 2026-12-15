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
