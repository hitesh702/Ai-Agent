/**
 * Billing usage for the signed-in business.
 *
 * Usage is recalculated from real Call and Lead rows for the current billing
 * period and saved as one BillingUsage row per period, so it can never drift.
 *
 * Billing period: the active subscription's period if it has one, otherwise
 * the current calendar month in the business timezone.
 */
import { Prisma, SubscriptionStatus, type Subscription } from "@prisma/client";
import { ApiError, requireApiBusiness } from "@/lib/api/http";
import { prisma } from "@/lib/db";
import { localDateInTimeZone, zonedDateTimeToUtc } from "@/lib/followups/schedule";
import { getPlan, normalizePlanName, type PlanName } from "./plans";

const ACTIVE_STATUSES: SubscriptionStatus[] = [
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
];

export type BusinessUsage = {
  /** Null when the business has no paid subscription. */
  plan: PlanName | null;
  /** False = no paid subscription, so included minutes and leads are zero. */
  hasActiveSubscription: boolean;
  periodStart: Date;
  periodEnd: Date;
  minutesUsed: number;
  includedMinutes: number | null;
  leadsUsed: number;
  includedLeads: number | null;
  callsUsed: number;
subscription: SafeSubscription | null; // Add this

};

/** Safe subscription details for the browser (no payment-provider IDs). */
export type SafeSubscription = {
  id: string;
  plan: PlanName | null;
  status: SubscriptionStatus;
  isActive: boolean;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  createdAt: Date;
};

// ---------- Session-based functions (use these in routes and pages) ----------

export async function getBusinessUsage(): Promise<BusinessUsage> {
  const { business } = await requireApiBusiness();
  return getUsageForBusiness(business.id);
}

export async function hasMinutesRemaining(): Promise<boolean> {
  return minutesRemaining(await getBusinessUsage());
}

/** Can the signed-in business add `newLeads` more leads this period? */
export async function hasLeadCapacity(newLeads = 1): Promise<boolean> {
  return leadCapacity(await getBusinessUsage(), newLeads);
}

export async function getBusinessSubscription(): Promise<SafeSubscription | null> {
  const { business } = await requireApiBusiness();
  return getSubscriptionForBusiness(business.id);
}

// ---------- Pure limit checks ----------

/** `null` limit = custom plan without a fixed limit. */
export function isWithinLimit(used: number, limit: number | null, adding = 1): boolean {
  if (limit === null) return true;
  return used + adding <= limit;
}

export function minutesRemaining(usage: Pick<BusinessUsage, "minutesUsed" | "includedMinutes">) {
  return usage.includedMinutes === null || usage.minutesUsed < usage.includedMinutes;
}

export function leadCapacity(
  usage: Pick<BusinessUsage, "leadsUsed" | "includedLeads">,
  newLeads = 1,
): boolean {
  if (!Number.isInteger(newLeads) || newLeads < 1) {
    throw new ApiError(400, "Number of new leads must be a whole number of 1 or more");
  }
  return isWithinLimit(usage.leadsUsed, usage.includedLeads, newLeads);
}

// ---------- Business-scoped functions (server only, pass a session-derived id) ----------

function toSafeSubscription(subscription: Subscription): SafeSubscription {
  return {
    id: subscription.id,
    plan: normalizePlanName(subscription.plan),
    status: subscription.status,
    isActive: ACTIVE_STATUSES.includes(subscription.status),
    currentPeriodStart: subscription.currentPeriodStart,
    currentPeriodEnd: subscription.currentPeriodEnd,
    createdAt: subscription.createdAt,
  };
}

export async function getSubscriptionForBusiness(
  businessId: string,
): Promise<SafeSubscription | null> {
  const subscription = await prisma.subscription.findFirst({
    where: { businessId },
    orderBy: { createdAt: "desc" },
  });
  return subscription ? toSafeSubscription(subscription) : null;
}

/** Paid plan that applies right now, or null when the business has not subscribed. */
export function effectivePlan(subscription: SafeSubscription | null): PlanName | null {
  return subscription?.isActive && subscription.plan ? subscription.plan : null;
}

function addMonth(date: string): string {
  const [year, month] = date.split("-").map(Number);
  return month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
}

export function resolveBillingPeriod(
  subscription: SafeSubscription | null,
  timeZone: string,
  now = new Date(),
): { periodStart: Date; periodEnd: Date } {
  const start = subscription?.isActive ? subscription.currentPeriodStart : null;
  const end = subscription?.isActive ? subscription.currentPeriodEnd : null;
  if (start && end && start <= now && now < end) {
    return { periodStart: start, periodEnd: end };
  }

  const monthStart = `${localDateInTimeZone(now, timeZone).slice(0, 7)}-01`;
  const periodStart = zonedDateTimeToUtc(monthStart, "00:00", timeZone);
  const periodEnd = zonedDateTimeToUtc(addMonth(monthStart), "00:00", timeZone);
  if (!periodStart || !periodEnd) {
    throw new Error(`Could not work out the billing period for time zone ${timeZone}`);
  }
  return { periodStart, periodEnd };
}

export async function getUsageForBusiness(
  businessId: string,
  now = new Date(),
): Promise<BusinessUsage> {
 const [business, subscription] = await Promise.all([
  prisma.business.findUnique({
    where: { id: businessId },
    select: { id: true, timezone: true },
  }),
  getSubscriptionForBusiness(businessId),
]);

if (!business) {
  throw new ApiError(404, "Business not found");
}
  const plan = effectivePlan(subscription);
  const { periodStart, periodEnd } = resolveBillingPeriod(subscription, business.timezone, now);
  const createdAt = { gte: periodStart, lt: periodEnd };

  const [callsUsed, callSeconds, leadsUsed] = await Promise.all([
    prisma.call.count({ where: { businessId: business.id, createdAt } }),
    prisma.call.aggregate({
      where: { businessId: business.id, createdAt, duration: { gt: 0 } },
      _sum: { duration: true },
    }),
    prisma.lead.count({ where: { businessId: business.id, createdAt } }),
  ]);
  // Total talk time rounded up to whole minutes (61 seconds = 2 minutes).
  const minutesUsed = Math.ceil((callSeconds._sum.duration ?? 0) / 60);

  try {
    await prisma.billingUsage.upsert({
      where: {
        businessId_periodStart_periodEnd: { businessId: business.id, periodStart, periodEnd },
      },
      create: { businessId: business.id, periodStart, periodEnd, minutesUsed, leadsUsed, callsUsed },
      update: { minutesUsed, leadsUsed, callsUsed },
    });
  } catch (error) {
    // Two first requests of a period can race on the unique key; the other one saved the same numbers.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
      throw error;
    }
  }

  const limits = plan ? getPlan(plan) : null;
  return {
    plan,
    hasActiveSubscription: Boolean(subscription?.isActive && subscription.plan),
    periodStart,
    periodEnd,
    minutesUsed,
    includedMinutes: limits ? limits.includedMinutes : 0,
    leadsUsed,
    includedLeads: limits ? limits.includedLeads : 0,
    callsUsed,
      subscription, 
  };
}
