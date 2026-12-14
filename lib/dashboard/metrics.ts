import {
  AppointmentStatus,
  CallStatus,
  FollowUpStatus,
  LeadStatus,
  type PrismaClient,
} from "@prisma/client";
import { calculateConversionRate, resolveDateRange } from "@/lib/analytics/analytics";
import { formatDuration, formatPercent } from "@/lib/analytics/format";
import { ApiError } from "@/lib/api/http";
import { classifyCallOutcome, isConversationOutcome } from "@/lib/calling/outcome";
import { prisma } from "@/lib/db";
import type { CallStatusUi, DashboardData, LeadStatusUi } from "@/component/dashboard/types";

const RECENT_CALLS = 8;

const LEAD_STATUS_UI: Record<string, LeadStatusUi> = {
  INTERESTED: "Interested",
  CONVERTED: "Converted",
  FOLLOW_UP: "Follow-up",
  NOT_INTERESTED: "Not Interested",
  NEW: "New",
  CALLING: "New",
  COMPLETED: "New",
  NO_RESPONSE: "New",
};

type DashboardCall = {
  id: string;
  businessId: string;
  status: string;
  duration: number | null;
  summary: string | null;
  endedReason: string | null;
  createdAt: Date;
  lead: {
    id: string;
    businessId: string;
    name: string;
    phone: string;
    status: string;
  } | null;
  agent: { name: string } | null;
  result: { interest: string | null } | null;
};

export function dashboardLeadStatus(status: string): LeadStatusUi {
  return LEAD_STATUS_UI[status] ?? "New";
}

/** Recent-call badge. Finished non-conversations are missed; queued calls are scheduled. */
export function dashboardCallStatus(call: {
  status: string;
  endedReason?: string | null;
  interest?: string | null;
}): CallStatusUi {
  const outcome = classifyCallOutcome({
    status: call.status,
    endedReason: call.endedReason,
    interest: call.interest,
  });
  if (outcome && isConversationOutcome(outcome)) return "Completed";
  if (outcome) return "Missed";
  if (call.status === CallStatus.QUEUED) return "Scheduled";
  return "In Progress";
}

export function formatDashboardWhen(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone,
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/**
 * Lifetime dashboard metrics for one business, plus calls created during
 * the current local day. Conversion matches analytics: interested or
 * converted leads divided by total leads. Cancelled follow-ups and
 * appointments are excluded. Completed calls are status ENDED.
 */
export async function getDashboardData(
  businessId: string,
  options: { now?: Date; db?: PrismaClient } = {},
): Promise<DashboardData> {
  if (!businessId) {
    throw new ApiError(401, "Sign in to view this dashboard.");
  }

  const db = options.db ?? prisma;
  const now = options.now ?? new Date();
  const business = await db.business.findUnique({
    where: { id: businessId },
    select: { timezone: true },
  });
  if (!business) throw new ApiError(404, "Business not found");

  const timeZone = business.timezone || "Asia/Kolkata";
  const today = resolveDateRange({ range: "today" }, timeZone, now);
  const owned = { businessId };

  const [totalLeads, interestedLeads, callsToday, completedCalls, followUps, appointments, recent] =
    await Promise.all([
      db.lead.count({ where: owned }),
      db.lead.count({
        where: {
          ...owned,
          status: { in: [LeadStatus.INTERESTED, LeadStatus.CONVERTED] },
        },
      }),
      db.call.count({
        where: { ...owned, createdAt: { gte: today.from, lt: today.to } },
      }),
      db.call.count({ where: { ...owned, status: CallStatus.ENDED } }),
      db.followUp.count({
        where: { ...owned, status: { not: FollowUpStatus.CANCELLED } },
      }),
      db.appointment.count({
        where: { ...owned, status: { not: AppointmentStatus.CANCELLED } },
      }),
      db.call.findMany({
        where: owned,
        include: { lead: true, agent: true, result: true },
        orderBy: { createdAt: "desc" },
        take: RECENT_CALLS,
      }),
    ]);

  const conversionRate = calculateConversionRate(interestedLeads, totalLeads);

  return {
    stats: [
      { id: "total-leads", label: "Total Leads", value: totalLeads, icon: "leads" },
      { id: "calls-today", label: "Calls Today", value: callsToday, icon: "calls" },
      {
        id: "completed-calls",
        label: "Completed Calls",
        value: completedCalls,
        icon: "completed",
      },
      {
        id: "interested",
        label: "Interested Leads",
        value: interestedLeads,
        icon: "interested",
      },
      { id: "follow-ups", label: "Follow-ups", value: followUps, icon: "followups" },
      { id: "appointments", label: "Appointments", value: appointments, icon: "appointments" },
      {
        id: "conversion",
        label: "Conversion Rate",
        value: formatPercent(conversionRate),
        hint: "Interested or converted leads",
        icon: "conversion",
      },
    ],
    recentCalls: (recent as DashboardCall[])
      .filter((call) => call.businessId === businessId && call.lead?.businessId === businessId)
      .map((call) => ({
        id: call.id,
        callId: call.id,
        leadId: call.lead!.id,
        customer: call.lead!.name,
        phone: call.lead!.phone,
        callStatus: dashboardCallStatus({
          status: call.status,
          endedReason: call.endedReason,
          interest: call.result?.interest,
        }),
        leadStatus: dashboardLeadStatus(call.lead!.status),
        duration:
          typeof call.duration === "number" && call.duration > 0
            ? formatDuration(call.duration)
            : "—",
        date: formatDashboardWhen(new Date(call.createdAt), timeZone),
        dateIso: new Date(call.createdAt).toISOString(),
        summary: call.summary ?? undefined,
        agentName: call.agent?.name,
      })),
  };
}
