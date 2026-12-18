import { securityLog } from "@/lib/security/log";
import { timingSafeSecretEqual } from "@/lib/security/monitoring-secret";

export const OPERATOR_SECRET_MIN_LENGTH = 32;

/**
 * Operator review is separate from a tenant session and from the monitoring secret.
 * A missing or reused secret disables the route. It is not required to boot the app.
 */
export function configuredOperatorSecret(): string | null {
  const secret = process.env.OPERATOR_SECRET?.trim() ?? "";
  if (secret.length < OPERATOR_SECRET_MIN_LENGTH) return null;
  for (const name of ["CRON_SECRET", "AUTH_SECRET", "OPS_MONITORING_SECRET"]) {
    const other = process.env[name]?.trim() ?? "";
    if (other && timingSafeSecretEqual(secret, other)) return null;
  }
  return secret;
}

export function hasValidOperatorSecret(request: Request): boolean {
  const expected = configuredOperatorSecret();
  const provided = request.headers.get("x-operator-secret");
  if (!expected || !provided) return false;
  const valid = timingSafeSecretEqual(expected, provided);
  if (!valid) securityLog("warn", "ops.rejected", { path: new URL(request.url).pathname, action: "operator" });
  return valid;
}
