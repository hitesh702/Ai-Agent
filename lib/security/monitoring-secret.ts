import { createHash, timingSafeEqual } from "node:crypto";
import { securityLog } from "@/lib/security/log";

/** SHA-256 digests are fixed length, so the comparison does not leak the secret or its length. */
export function timingSafeSecretEqual(expected: string, provided: string): boolean {
  const left = createHash("sha256").update(expected, "utf8").digest();
  const right = createHash("sha256").update(provided, "utf8").digest();
  return timingSafeEqual(left, right);
}

export const OPS_MONITORING_SECRET_MIN_LENGTH = 32;

/**
 * The monitoring secret used by GET /api/ops/status.
 * Missing, short, or reused values are rejected. This does not read CRON_SECRET as a fallback.
 */
export function configuredOpsMonitoringSecret(): string | null {
  const secret = process.env.OPS_MONITORING_SECRET?.trim() ?? "";
  if (secret.length < OPS_MONITORING_SECRET_MIN_LENGTH) return null;
  const cron = process.env.CRON_SECRET?.trim() ?? "";
  const auth = process.env.AUTH_SECRET?.trim() ?? "";
  if (cron && timingSafeSecretEqual(secret, cron)) return null;
  if (auth && timingSafeSecretEqual(secret, auth)) return null;
  return secret;
}

/** True when the request carries `x-ops-secret` for a valid monitoring secret. */
export function hasValidOpsMonitoringSecret(request: Request): boolean {
  const expected = configuredOpsMonitoringSecret();
  const provided = request.headers.get("x-ops-secret");
  if (!expected || !provided) return false;
  const valid = timingSafeSecretEqual(expected, provided);
  if (!valid) securityLog("warn", "ops.rejected", { path: new URL(request.url).pathname });
  return valid;
}
