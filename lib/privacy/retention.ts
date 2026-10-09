/**
 * Central data-retention periods. These are application defaults only.
 * They are not legally required periods. Set an env var to 0 to skip that
 * category (the job will not delete that type of data).
 */

export type RetentionCategory =
  | "lead"
  | "callMetadata"
  | "transcript"
  | "recording"
  | "log";

export type RetentionPolicy = {
  /** Days after which lead PII may be anonymized. null = skip. */
  leadDays: number | null;
  callMetadataDays: number | null;
  transcriptDays: number | null;
  recordingDays: number | null;
  logDays: number | null;
};

const DEFAULTS: RetentionPolicy = {
  leadDays: 365,
  callMetadataDays: 365,
  transcriptDays: 365,
  recordingDays: 90,
  logDays: 90,
};

function parseDays(name: string, fallback: number): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n < 0) return fallback;
  if (n === 0) return null;
  return Math.min(Math.floor(n), 3650);
}

export function getRetentionPolicy(): RetentionPolicy {
  return {
    leadDays: parseDays("DATA_RETENTION_DAYS", DEFAULTS.leadDays!),
    callMetadataDays: parseDays("DATA_RETENTION_DAYS", DEFAULTS.callMetadataDays!),
    transcriptDays: parseDays("TRANSCRIPT_RETENTION_DAYS", DEFAULTS.transcriptDays!),
    recordingDays: parseDays("RECORDING_RETENTION_DAYS", DEFAULTS.recordingDays!),
    logDays: parseDays("LOG_RETENTION_DAYS", DEFAULTS.logDays!),
  };
}

export function cutoffFromDays(days: number | null, now = new Date()): Date | null {
  if (days == null || days <= 0) return null;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export function describeRetentionPolicy(policy = getRetentionPolicy()) {
  const label = (days: number | null) =>
    days == null ? "disabled (not applied)" : `${days} days (application default, not a legal requirement)`;
  return {
    leadData: label(policy.leadDays),
    callMetadata: label(policy.callMetadataDays),
    transcripts: label(policy.transcriptDays),
    recordings: label(policy.recordingDays),
    applicationLogs: label(policy.logDays),
  };
}
