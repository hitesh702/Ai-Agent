"use client";

import Link from "next/link";
import { useState } from "react";
import type { AnalyticsMetrics, AnalyticsRange, AnalyticsResult } from "@/lib/analytics/analytics";
import { formatDuration, formatPercent, hasAnalyticsData } from "@/lib/analytics/format";

const FILTERS: Array<{ value: AnalyticsRange; label: string }> = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7 Days" },
  { value: "30d", label: "30 Days" },
  { value: "custom", label: "Custom Range" },
];

const CARDS: Array<{ label: string; value: (m: AnalyticsMetrics) => string }> = [
  { label: "Total Leads", value: (m) => String(m.totalLeads) },
  { label: "Calls Attempted", value: (m) => String(m.callsAttempted) },
  { label: "Calls Connected", value: (m) => String(m.callsConnected) },
  { label: "Connection Rate", value: (m) => formatPercent(m.connectionRate) },
  { label: "Interested Leads", value: (m) => String(m.interestedLeads) },
  { label: "Follow-ups", value: (m) => String(m.followUps) },
  { label: "Appointments", value: (m) => String(m.appointments) },
  { label: "Conversion Rate", value: (m) => formatPercent(m.conversionRate) },
  { label: "Average Call Duration", value: (m) => formatDuration(m.averageCallDuration) },
];

function formatDay(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function AnalyticsDashboard({
  initial,
  advanced,
}: {
  initial: AnalyticsResult;
  advanced: boolean;
}) {
  const [data, setData] = useState(initial);
  const [filter, setFilter] = useState<AnalyticsRange>(initial.range.type);
  const [startDate, setStartDate] = useState(initial.range.start);
  const [endDate, setEndDate] = useState(initial.range.end);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(params: Record<string, string>) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/analytics?${new URLSearchParams(params)}`);
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        setError(body?.error ?? "Could not load analytics. Please try again.");
        return;
      }
      setData(body.data);
    } catch {
      setError("Could not load analytics. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  function choose(next: AnalyticsRange) {
    if (!advanced && next !== "today") {
      setError("Advanced analytics is included with Growth.");
      return;
    }
    setFilter(next);
    setError(null);
    if (next !== "custom") void load({ range: next });
  }

  function applyCustom(event: React.FormEvent) {
    event.preventDefault();
    if (!startDate || !endDate) return setError("Choose a start date and an end date.");
    if (startDate > endDate) return setError("Start date cannot be after end date.");
    void load({ startDate, endDate });
  }

  const { range, metrics } = data;

  return (
    <>
      <div className="analytics-filters" role="group" aria-label="Date range">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            className={`analytics-filter${filter === f.value ? " is-active" : ""}`}
            aria-pressed={filter === f.value}
            disabled={loading || (!advanced && f.value !== "today")}
            onClick={() => choose(f.value)}
          >
            {f.label}
          </button>
        ))}
      </div>
      {advanced ? null : (
        <p className="analytics-upgrade">
          Today is included with Starter.{" "}
          <Link href="/dashboard/billing">Upgrade to Growth</Link> for 7-day, 30-day and custom ranges.
        </p>
      )}

      {filter === "custom" ? (
        <form className="analytics-custom" onSubmit={applyCustom}>
          <label>
            Start Date
            <input
              type="date"
              value={startDate}
              max={endDate || undefined}
              onChange={(e) => setStartDate(e.target.value)}
              required
            />
          </label>
          <label>
            End Date
            <input
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => setEndDate(e.target.value)}
              required
            />
          </label>
          <button type="submit" className="primary-btn" disabled={loading}>
            Apply
          </button>
        </form>
      ) : null}

      {error ? <p className="form-error analytics-error">{error}</p> : null}

      <p className="analytics-range">
        {loading
          ? "Loading analytics…"
          : range.start === range.end
            ? `Showing ${formatDay(range.start)} (${range.timeZone})`
            : `Showing ${formatDay(range.start)} – ${formatDay(range.end)} (${range.timeZone})`}
      </p>

      {hasAnalyticsData(metrics) ? (
        <div className={`analytics-grid${loading ? " is-loading" : ""}`} aria-busy={loading}>
          {CARDS.map((card) => (
            <div key={card.label} className="dash-stat">
              <span>{card.label}</span>
              <strong>{card.value(metrics)}</strong>
            </div>
          ))}
        </div>
      ) : (
        <section className="dash-panel analytics-empty" aria-busy={loading}>
          <strong>No analytics data yet.</strong>
          <p>Start making calls and adding leads to see your business analytics.</p>
        </section>
      )}
    </>
  );
}
