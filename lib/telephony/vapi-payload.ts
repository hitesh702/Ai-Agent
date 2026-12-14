import { normalizeDurationSeconds } from "@/lib/billing/minutes";

const TERMINAL_STATUSES = new Set([
  "ended",
  "failed",
  "busy",
  "no-answer",
  "canceled",
  "cancelled",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asFinite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asDate(value: unknown): Date | undefined {
  const raw = asString(value);
  if (!raw) return undefined;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export type VapiCallFacts = {
  eventType?: string;
  providerCallId?: string;
  status: string;
  startedAt?: Date;
  endedAt?: Date;
  /** Whole seconds, when the provider gave a usable duration or both timestamps. */
  durationSeconds?: number;
  endedReason?: string;
  /**
   * True when this event is a final report and the duration is known.
   * A later delivery of the same final duration must not be billed again.
   */
  billingFinal: boolean;
  terminal: boolean;
};

function firstDate(values: unknown[]): Date | undefined {
  for (const value of values) {
    const date = asDate(value);
    if (date) return date;
  }
  return undefined;
}

function durationFromPayload(sources: Record<string, unknown>[]): number | undefined {
  for (const source of sources) {
    const seconds = asFinite(source.durationSeconds) ?? asFinite(source.duration);
    if (seconds != null) {
      const normalized = normalizeDurationSeconds(seconds);
      if (normalized != null) return normalized;
    }
    const millis = asFinite(source.durationMs);
    if (millis != null) {
      const normalized = normalizeDurationSeconds(millis / 1000);
      if (normalized != null) return normalized;
    }
  }
  return undefined;
}

/**
 * Read timing from a Vapi server payload.
 * Duration is accepted from durationSeconds, duration, durationMs, or
 * startedAt/endedAt. It is never taken from a caller-supplied price or balance.
 */
export function extractVapiCallFacts(payload: Record<string, unknown>): VapiCallFacts {
  const message = asRecord(payload.message);
  const root = message ?? payload;
  const call = asRecord(root.call) ?? asRecord(payload.call) ?? {};
  const eventType = asString(message?.type) ?? asString(payload.type);
  const sources = [root, call, payload];

  const startedAt = firstDate(sources.flatMap((source) => [source.startedAt]));
  const endedAt = firstDate(sources.flatMap((source) => [source.endedAt]));
  let durationSeconds = durationFromPayload(sources);
  if (durationSeconds == null && startedAt && endedAt && endedAt.getTime() >= startedAt.getTime()) {
    const normalized = normalizeDurationSeconds((endedAt.getTime() - startedAt.getTime()) / 1000);
    if (normalized != null) durationSeconds = normalized;
  }

  const status =
    asString(call.status) ||
    asString(root.status) ||
    (eventType === "end-of-call-report" ? "ended" : "unknown");
  const terminal = TERMINAL_STATUSES.has(status) || eventType === "end-of-call-report";
  const endedReason = asString(root.endedReason) || asString(call.endedReason);
  const reason = `${status} ${endedReason ?? ""}`.toLowerCase();
  const closedWithoutConversation = /no-answer|did-not-answer|busy|cancel|fail/.test(reason);
  // The end-of-call report is the billed duration for a connected call.
  // Unanswered, failed, busy, and cancelled calls can be billed from the
  // status event, because that event is their final result.
  const billingFinal = durationSeconds != null && (
    eventType === "end-of-call-report" ||
    eventType == null ||
    eventType === "call" ||
    (terminal && closedWithoutConversation && eventType !== "transcript")
  );

  return {
    eventType,
    providerCallId: asString(call.id) || asString(payload.id),
    status,
    startedAt,
    endedAt,
    durationSeconds,
    endedReason,
    terminal,
    billingFinal,
  };
}
