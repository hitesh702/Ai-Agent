import { ApiError } from "@/lib/api/errors";
import { hasValidCronSecret } from "@/lib/api/http";

/**
 * Operator diagnostics stay off in production unless the matching flag is the
 * exact string "true". A missing or empty cron secret never authorizes them.
 */
export function isDiagnosticEnabled(flagName: string): boolean {
  if (process.env.NODE_ENV === "production") {
    return process.env[flagName] === "true";
  }
  return process.env[flagName] !== "false";
}

export function assertOperatorDiagnostic(request: Request, flagName: string): void {
  if (!isDiagnosticEnabled(flagName)) {
    throw new ApiError(404, "Not found");
  }
  if (!hasValidCronSecret(request)) {
    throw new ApiError(401, "Unauthorized");
  }
}
