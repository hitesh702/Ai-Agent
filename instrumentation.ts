/**
 * Production boot checks. Values are never printed.
 * Next.js loads this file once when a server starts. The production build
 * phase is skipped so compiling does not require live secrets.
 */
import { configuredOpsMonitoringSecret } from "@/lib/security/monitoring-secret";
import { validateRazorpayKeys } from "@/lib/billing/razorpay/environment";
import { databaseNameFromUri, isolatedRuntimeDatabaseError, productionStartupDatabaseError } from "@/lib/db/database-name";
import { productionEmailConfigurationError } from "@/lib/email/provider";
import { productionTelegramConfigurationError } from "@/lib/ops/telegram";

function requireSecret(name: string, minLength: number) {
  const value = process.env[name]?.trim() ?? "";
  if (value.length < minLength) {
    throw new Error(`${name} must be set to at least ${minLength} characters in production`);
  }
}

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.SMARTCALL_SMOKE === "1" || process.env.SMARTCALL_WORKER === "1") {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Isolated runtime cannot start in production");
    }
    const isolatedError = isolatedRuntimeDatabaseError(
      process.env.MONGODB_URI?.trim() ?? "",
      process.env.SMARTCALL_SMOKE === "1" ? "smoke" : "worker",
    );
    if (isolatedError) throw new Error(isolatedError);
  }
  if (process.env.NODE_ENV !== "production") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  requireSecret("AUTH_SECRET", 32);
  requireSecret("SUPPRESSION_HMAC_SECRET", 32);
  if ((process.env.SUPPRESSION_HMAC_SECRET?.trim() ?? "") === (process.env.AUTH_SECRET?.trim() ?? "")) {
    throw new Error("SUPPRESSION_HMAC_SECRET must be different from AUTH_SECRET in production");
  }
  requireSecret("VAPI_WEBHOOK_SECRET", 16);
  requireSecret("CRON_SECRET", 16);
  if (!configuredOpsMonitoringSecret()) {
    throw new Error(
      "OPS_MONITORING_SECRET must be set to at least 32 characters and must differ from CRON_SECRET and AUTH_SECRET in production",
    );
  }
  requireSecret("RAZORPAY_WEBHOOK_SECRET", 8);
  requireSecret("RAZORPAY_KEY_SECRET", 8);
  validateRazorpayKeys();

  const appUrl = process.env.APP_URL?.trim() ?? "";
  if (!appUrl.startsWith("https://")) {
    throw new Error("APP_URL must be an https URL in production");
  }

  const uri = process.env.MONGODB_URI?.trim() ?? "";
  if (!uri) {
    throw new Error("MONGODB_URI must be set in production");
  }
  let databaseName = "";
  try {
    databaseName = databaseNameFromUri(uri);
  } catch {
    throw new Error("MONGODB_URI must be a valid MongoDB URL in production");
  }
  if (productionStartupDatabaseError(databaseName)) {
    throw new Error("MONGODB_URI must use the fresh production database smartcall_production");
  }
  const emailError = productionEmailConfigurationError();
  if (emailError) throw new Error(emailError);
  const telegramError = productionTelegramConfigurationError();
  if (telegramError) throw new Error(telegramError);

  if (process.env.RAZORPAY_DIAGNOSTICS === "true") {
    try {
      const { runStartupRazorpayPlanDiagnostics } = await import("@/lib/billing/razorpay/plan-diagnostics-run");
      await runStartupRazorpayPlanDiagnostics();
    } catch {
      // Logged inside the diagnostic. A plan check must not stop the server.
    }
  }
}
