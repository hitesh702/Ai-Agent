import { CallStatus, FollowUpStatus, LeadStatus } from "@prisma/client";
import { z } from "zod";
import { ApiError } from "@/lib/api/http";
import { classifyCallOutcome, isConversationOutcome } from "@/lib/calling/outcome";
import { prisma } from "@/lib/db";
import { localDateInTimeZone, zonedDateTimeToUtc } from "@/lib/followups/schedule";

/**
 * Business analytics for a date range in the business timezone.
 * Every metric counts records created inside the range:
 * - Total Leads / Interested Leads: leads added in the range (interested = INTERESTED or CONVERTED)
 * - Calls Attempted: every call started in the range; Calls Connected: calls that reached a conversation
 * - Follow-ups: follow-ups created in the range (cancelled ones excluded)
 * - Appointments: appointments booked in the range (cancelled ones excluded)
 */

const MAX_RANGE_DAYS = 366;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const ANALYTICS_RANGES = ["today", "7d", "30d", "custom"] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

const dateParam = z
  .string()
  .trim()
  .regex(DATE, "Use the date format YYYY-MM-DD")
  .refine((value) => zonedDateTimeToUtc(value, "00:00", "UTC") !== null, "That date does not exist");

export const analyticsQuerySchema = z
  .object({
    range: z
      .enum(ANALYTICS_RANGES, { message: "Range must be today, 7d, 30d or custom" })
      .optional(),
    startDate: dateParam.optional(),
    endDate: dateParam.optional(),
  })
  .refine((q) => q.range !== "custom" || (q.startDate && q.endDate), {
    message: "Choose a start date and an end date",
  })
  .refine((q) => Boolean(q.startDate) === Boolean(q.endDate), {
    message: "Choose both a start date and an end date",
  });

export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;

export type ResolvedRange = {
  range: AnalyticsRange;
  /** First and last day shown, as YYYY-MM-DD in the business timezone */
  start: string;
  end: string;
  /** UTC instants: `from` inclusive, `to` exclusive */
  from: Date;
  to: Date;
};

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The one place analytics turns a filter into a start/end range. */
export function resolveDateRange(
  query: AnalyticsQuery,
  timeZone: string,
  now = new Date(),
): ResolvedRange {
  const today = localDateInTimeZone(now, timeZone);
  const range: AnalyticsRange = query.startDate ? "custom" : (query.range ?? "today");

  let start = today;
  let end = today;
  if (range === "7d") start = addDays(today, -6);
  if (range === "30d") start = addDays(today, -29);
  if (range === "custom") {
    start = query.startDate!;
    end = query.endDate!;
    if (start > end) throw new ApiError(400, "Start date cannot be after end date");
    if (addDays(start, MAX_RANGE_DAYS) <= end) {
      throw new ApiError(400, `Choose a range of at most ${MAX_RANGE_DAYS} days`);
    }
  }

  const from = zonedDateTimeToUtc(start, "00:00", timeZone);
  const to = zonedDateTimeToUtc(addDays(end, 1), "00:00", timeZone);
  if (!from || !to) throw new ApiError(400, "Invalid date range");
  return { range, start, end, from, to };
}

export function calculateRate(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

export const calculateConnectionRate = calculateRate;
export const calculateConversionRate = calculateRate;

/** Average in whole seconds of the durations that are real numbers above zero. */
export function calculateAverageCallDuration(durations: Array<number | null>): number {
  const valid = durations.filter((d): d is number => typeof d === "number" && d > 0);
  if (valid.length === 0) return 0;
  return Math.round(valid.reduce((sum, d) => sum + d, 0) / valid.length);
}

export type AnalyticsMetrics = {
  totalLeads: number;
  callsAttempted: number;
  callsConnected: number;
  connectionRate: number;
  interestedLeads: number;
  followUps: number;
  appointments: number;
  conversionRate: number;
  /** Seconds */
  averageCallDuration: number;
};

export type AnalyticsResult = {
  range: { type: AnalyticsRange; start: string; end: string; timeZone: string };
  metrics: AnalyticsMetrics;
};

export async function getAnalytics(
  businessId: string,
  query: AnalyticsQuery,
  now = new Date(),
): Promise<AnalyticsResult> {
  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: { timezone: true },
  });
  if (!business) throw new ApiError(404, "Business not found");

  const timeZone = business.timezone || "Asia/Kolkata";
  const range = resolveDateRange(query, timeZone, now);
  const createdAt = { gte: range.from, lt: range.to };

  const [totalLeads, interestedLeads, callsAttempted, endedCalls, followUps, appointments] =
    await Promise.all([
      prisma.lead.count({ where: { businessId, createdAt } }),
      prisma.lead.count({
        where: {
          businessId,
          createdAt,
          status: { in: [LeadStatus.INTERESTED, LeadStatus.CONVERTED] },
        },
      }),
      prisma.call.count({ where: { businessId, createdAt } }),
      prisma.call.findMany({
        where: { businessId, createdAt, status: CallStatus.ENDED },
        select: { endedReason: true, duration: true, result: { select: { interest: true } } },
      }),
      prisma.followUp.count({
        where: { businessId, createdAt, status: { not: FollowUpStatus.CANCELLED } },
      }),
      prisma.appointment.count({
        where: { businessId, createdAt, status: { not: "CANCELLED" } },
      }),
    ]);

  const connected = endedCalls.filter((call) => {
    const outcome = classifyCallOutcome({
      status: CallStatus.ENDED,
      endedReason: call.endedReason,
      interest: call.result?.interest,
    });
    return outcome !== null && isConversationOutcome(outcome);
  });

  return {
    range: { type: range.range, start: range.start, end: range.end, timeZone },
    metrics: {
      totalLeads,
      callsAttempted,
      callsConnected: connected.length,
      connectionRate: calculateConnectionRate(connected.length, callsAttempted),
      interestedLeads,
      followUps,
      appointments,
      conversionRate: calculateConversionRate(interestedLeads, totalLeads),
      averageCallDuration: calculateAverageCallDuration(connected.map((c) => c.duration)),
    },
  };
}