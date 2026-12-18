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
import { prisma, type DatabaseClient } from "@/lib/db";
import { BillingUsageModel } from "@/lib/models/mongoose";
import { localDateInTimeZone, zonedDateTimeToUtc } from "@/lib/followups/schedule";
import { paymentEnvironment, storedPaymentEnvironment } from "@/lib/billing/razorpay/environment";
import { periodMinutesFromSeconds } from "./minutes";
import { getPlan, normalizePlanName, type PlanName } from "./plans";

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
  agentsUsed: number;
  includedAgents: number | null;
  callsUsed: number;
  subscription: SafeSubscription | null;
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
  cancellationStatus: string | null;
  cancellationEffectiveAt: Date | null;
  /** True when this workspace can ask Razorpay to stop renewal at period end. */
  canRequestCancellation: boolean;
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

/**
 * Same comparison the usage-hold update uses: counted rows, plus unexpired
 * holds from other requests, plus this request, must stay within the limit.
 */
export function reservationFits(observed: number, held: number, amount: number, limit: number): boolean {
  return observed + held + amount <= limit;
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

function toSafeSubscription(subscription: Subscription, now: Date): SafeSubscription {
  return {
    id: subscription.id,
    plan: normalizePlanName(subscription.plan),
    status: subscription.status,
    isActive: subscriptionIsEntitled(subscription, now),
    currentPeriodStart: subscription.currentPeriodStart,
    currentPeriodEnd: subscription.currentPeriodEnd,
    createdAt: subscription.createdAt,
    cancellationStatus: subscription.cancellationStatus,
    cancellationEffectiveAt: subscription.cancellationEffectiveAt,
    canRequestCancellation: Boolean(
      subscription.providerSubscriptionId
      && subscriptionIsEntitled(subscription, now)
      && subscription.cancellationStatus !== "accepted",
    ),
  };
}

export async function getSubscriptionForBusiness(
  businessId: string,
  now = new Date(),
  db: DatabaseClient = prisma,
): Promise<SafeSubscription | null> {
  const subscription = await db.subscription.findFirst({
    where: { businessId },
    orderBy: { createdAt: "desc" },
  });
  return subscription ? toSafeSubscription(subscription, now) : null;
}

/** Server-side lead cap. Callers must pass the signed-in business id. */
export async function requireLeadCapacity(businessId: string, adding = 1, now = new Date()) {
  const usage = await getUsageForBusiness(businessId, now);
  if (!usage.hasActiveSubscription) {
    throw new ApiError(402, "Subscribe to a plan before adding leads.");
  }
  if (!leadCapacity(usage, adding)) {
    throw new ApiError(402, "This plan has no leads left for this period.");
  }
}

/**
 * Paid features apply only while the subscription is active or trialing and
 * the stored period has not ended. A missing end date keeps the previous
 * behaviour for rows created before periods were recorded. Past-due,
 * cancelled, and pending subscriptions are not entitled.
 */
export function subscriptionIsEntitled(
  subscription: {
    status: SubscriptionStatus;
    currentPeriodEnd: Date | null;
    paymentEnvironment?: string | null;
  },
  now = new Date(),
): boolean {
  if (
    subscription.status !== SubscriptionStatus.ACTIVE &&
    subscription.status !== SubscriptionStatus.TRIALING
  ) {
    return false;
  }
  // A local trial is not a Razorpay payment. A paid row entitles this process
  // only when it was created in the same test or live environment.
  if (
    subscription.status === SubscriptionStatus.ACTIVE &&
    storedPaymentEnvironment(subscription.paymentEnvironment) !== paymentEnvironment()
  ) {
    return false;
  }
  return subscription.currentPeriodEnd === null || subscription.currentPeriodEnd > now;
}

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
  db: DatabaseClient = prisma,
): Promise<BusinessUsage> {
  const businessSelect = {
    where: { id: businessId },
    select: { id: true, timezone: true },
  } as const;
  // A transaction session cannot run queries concurrently. Outside a transaction
  // the same reads stay parallel.
  const [business, subscription] = db.dbSession
    ? [
        await db.business.findUnique(businessSelect),
        await getSubscriptionForBusiness(businessId, now, db),
      ]
    : await Promise.all([
        db.business.findUnique(businessSelect),
        getSubscriptionForBusiness(businessId, now, db),
      ]);

  if (!business) {
    throw new ApiError(404, "Business not found");
  }
  const plan = effectivePlan(subscription);
  const { periodStart, periodEnd } = resolveBillingPeriod(subscription, business.timezone, now);
  const createdAt = { gte: periodStart, lt: periodEnd };
  const callWhere = { businessId: business.id, createdAt };

  const callsUsed = () => db.call.count({ where: callWhere });
  const callSeconds = () =>
    db.call.aggregate({
      where: { ...callWhere, duration: { gt: 0 } },
      _sum: { duration: true },
    });
  const leadsUsedQuery = () => db.lead.count({ where: callWhere });
  const agentsUsedQuery = () => db.agent.count({ where: { businessId: business.id } });

  const [callsUsedCount, callSecondTotals, leadsUsed, agentsUsed] = db.dbSession
    ? [
        await callsUsed(),
        await callSeconds(),
        await leadsUsedQuery(),
        await agentsUsedQuery(),
      ]
    : await Promise.all([callsUsed(), callSeconds(), leadsUsedQuery(), agentsUsedQuery()]);

  // Period policy: ceil(sum of positive call seconds / 60). Two 30-second calls are 1 minute.
  // Each call contributes its stored duration once. See lib/billing/minutes.ts.
  const minutesUsed = periodMinutesFromSeconds(callSecondTotals._sum.duration ?? 0);

  try {
    await BillingUsageModel.init();
    await db.billingUsage.upsert({
      where: {
        businessId_periodStart_periodEnd: { businessId: business.id, periodStart, periodEnd },
      },
      create: { businessId: business.id, periodStart, periodEnd, minutesUsed, leadsUsed, callsUsed: callsUsedCount },
      update: { minutesUsed, leadsUsed, callsUsed: callsUsedCount },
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
    agentsUsed,
    includedAgents: limits ? limits.includedAgents : 0,
    callsUsed: callsUsedCount,
    subscription,
  };
}
