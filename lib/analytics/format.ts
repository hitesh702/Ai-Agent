/** Browser-safe display helpers for analytics (no database imports). */
import type { AnalyticsMetrics } from "./analytics";

export function hasAnalyticsData(metrics: AnalyticsMetrics): boolean {
  return (
    metrics.totalLeads + metrics.callsAttempted + metrics.followUps + metrics.appointments > 0
  );
}

/** 154 → "2m 34s" */
export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0));
  return `${Math.floor(safe / 60)}m ${safe % 60}s`;
}

/** 70.93 → "70.9%" */
export function formatPercent(value: number): string {
  return `${Number.isFinite(value) ? value : 0}%`;
}
