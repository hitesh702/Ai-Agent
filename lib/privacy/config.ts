/**
 * Deployment-level privacy/compliance switches.
 * None of these values are legal requirements; they are application defaults
 * the operator can change. Empty env vars fall back to the defaults below.
 */
import type { Business } from "@prisma/client";

function envFlag(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return defaultValue;
  if (raw === "false" || raw === "0" || raw === "off" || raw === "no") return false;
  if (raw === "true" || raw === "1" || raw === "on" || raw === "yes") return true;
  return defaultValue;
}

function envText(name: string): string | null {
  const raw = process.env[name]?.trim();
  return raw ? raw.slice(0, 500) : null;
}

function envInt(name: string): number | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

export const DEFAULT_AI_DISCLOSURE =
  "This call is with an AI assistant, not a human representative.";

export const DEFAULT_RECORDING_DISCLOSURE =
  "This call may be recorded so the business can review the conversation.";

/** Global kill-switches and default copy from the environment. */
export function getDeploymentComplianceConfig() {
  return {
    callingEnabled: envFlag("CALLING_ENABLED", true),
    recordingEnabled: envFlag("CALL_RECORDING_ENABLED", false),
    recordingDisclosureEnabled: envFlag("CALL_RECORDING_DISCLOSURE_ENABLED", true),
    recordingDisclosureText: envText("CALL_RECORDING_DISCLOSURE_TEXT"),
    aiDisclosureEnabled: envFlag("AI_DISCLOSURE_ENABLED", true),
    aiDisclosureText: envText("AI_DISCLOSURE_TEXT"),
    optOutEnabled: envFlag("OPT_OUT_ENABLED", true),
    maxCallAttemptsCap: envInt("MAX_CALL_ATTEMPTS"),
    callingWindowStart: envText("CALLING_WINDOW_START"),
    callingWindowEnd: envText("CALLING_WINDOW_END"),
  };
}

export type EffectiveComplianceConfig = {
  callingEnabled: boolean;
  recordingEnabled: boolean;
  recordingDisclosureEnabled: boolean;
  recordingDisclosureText: string;
  aiDisclosureEnabled: boolean;
  aiDisclosureText: string;
  optOutEnabled: boolean;
  maxCallAttemptsCap: number | null;
};

/**
 * Effective settings for one workspace: env kill-switches AND the business
 * row. A business cannot turn recording or calling on if the deployment
 * disabled them.
 */
export function getEffectiveComplianceConfig(
  business: Pick<
    Business,
    | "callingEnabled"
    | "recordingEnabled"
    | "recordingDisclosureEnabled"
    | "recordingDisclosureText"
    | "aiDisclosureEnabled"
    | "aiDisclosureText"
  >,
): EffectiveComplianceConfig {
  const env = getDeploymentComplianceConfig();
  const recordingOn = env.recordingEnabled && business.recordingEnabled;
  const aiOn = env.aiDisclosureEnabled && business.aiDisclosureEnabled;
  const recDiscOn =
    recordingOn && env.recordingDisclosureEnabled && business.recordingDisclosureEnabled;

  return {
    callingEnabled: env.callingEnabled && business.callingEnabled,
    recordingEnabled: recordingOn,
    recordingDisclosureEnabled: recDiscOn,
    recordingDisclosureText:
      (business.recordingDisclosureText?.trim() ||
        env.recordingDisclosureText ||
        DEFAULT_RECORDING_DISCLOSURE
      ).slice(0, 500),
    aiDisclosureEnabled: aiOn,
    aiDisclosureText:
      (business.aiDisclosureText?.trim() ||
        env.aiDisclosureText ||
        DEFAULT_AI_DISCLOSURE
      ).slice(0, 500),
    optOutEnabled: env.optOutEnabled,
    maxCallAttemptsCap: env.maxCallAttemptsCap,
  };
}

export function capMaxAttempts(requested: number, cap: number | null): number {
  if (cap == null || cap <= 0) return requested;
  return Math.min(requested, cap);
}

/** Spoken line prepended to the agent's first message when disclosures are on. */
export function buildCallOpeningDisclosures(config: EffectiveComplianceConfig): string {
  const parts: string[] = [];
  if (config.aiDisclosureEnabled) parts.push(config.aiDisclosureText);
  if (config.recordingDisclosureEnabled) parts.push(config.recordingDisclosureText);
  return parts.join(" ");
}
