import { jsonError, jsonOk } from "@/lib/api/http";
import {
  claimNetworkDiagnostic,
  networkDiagnosticsEnabled,
  releaseNetworkDiagnostic,
  runNetworkDiagnostics,
} from "@/lib/ops/network-diagnostics";
import { hasValidOpsMonitoringSecret } from "@/lib/security/monitoring-secret";

/**
 * Temporary outbound connectivity check for two fixed hosts.
 * Auth is the same `x-ops-secret` as GET /api/ops/status. The route is off
 * unless OPS_NETWORK_DIAGNOSTICS_ENABLED is exactly true. It does not read
 * provider credentials, send messages, or write to the database.
 */
export async function GET(request: Request) {
  if (!hasValidOpsMonitoringSecret(request)) return noStore(jsonError(401, "Unauthorized"));
  if (!networkDiagnosticsEnabled()) return noStore(jsonError(404, "Not found"));
  const slot = claimNetworkDiagnostic();
  if (slot === "limited") return noStore(jsonError(429, "Too many requests", { retryAfterSeconds: 600 }));
  if (slot === "busy") return noStore(jsonError(429, "Too many requests", { retryAfterSeconds: 15 }));
  try {
    return noStore(jsonOk(await runNetworkDiagnostics()));
  } catch {
    return noStore(jsonError(500, "Diagnostic failed"));
  } finally {
    releaseNetworkDiagnostic();
  }
}

function noStore(response: Response) {
  response.headers.set("Cache-Control", "no-store");
  return response;
}
