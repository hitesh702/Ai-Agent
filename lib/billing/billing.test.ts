import "@/lib/testing/require-launcher";
/**
 * Billing tests (plans, usage, limits, costs) against real database rows.
 * Run with npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CallStatus, SubscriptionStatus } from "@prisma/client";
import { ApiError } from "../api/errors";
import { prisma } from "../db";
import * as plansRoute from "../../app/api/billing/plans/route";
import * as subscriptionRoute from "../../app/api/billing/subscription/route";
import * as usageRoute from "../../app/api/billing/usage/route";
import { calculateCallCost, estimatePlanMargin, sumCallCosts } from "./costs";
import {
  BILLING_PLANS,
  formatPlanLimit,
  formatPlanPrice,
  getPlan,
  listPlans,
  normalizePlanName,
} from "./plans";
import {
  getUsageForBusiness,
  isWithinLimit,
  leadCapacity,
  minutesRemaining,
  requireLeadCapacity,
  resolveBillingPeriod,
  subscriptionIsEntitled,
} from "./usage";

/** Thursday 1 Oct 2026, 12:00 in India → billing month is October 2026. */
const NOW = new Date("2026-10-01T06:30:00.000Z");
const IN_PERIOD = new Date("2026-10-01T04:00:00.000Z");
const LAST_MONTH = new Date("2026-09-30T18:00:00.000Z"); // 30 Sep, 23:30 in India

const suffix = `billing-${Date.now()}`;
const businessIds: string[] = [];

async function createBusiness(name: string) {
  const owner = await prisma.user.create({
    data: { name, email: `${name}-${suffix}@example.com`, passwordHash: "x" },
  });
  const business = await prisma.business.create({
    data: { ownerId: owner.id, name: `${name} ${suffix}`, timezone: "Asia/Kolkata" },
  });
  businessIds.push(business.id);
  return business.id;
}

async function subscribe(businessId: string, plan: string, status: SubscriptionStatus) {
  await prisma.subscription.create({ data: { businessId, plan, status } });
}

let businessA = "";
let businessB = "";

async function seedBusinessA() {
  const agent = await prisma.agent.create({ data: { businessId: businessA, name: "Priya" } });
  const lead = await prisma.lead.create({
    data: { businessId: businessA, name: "Rahul", phone: "9876500001", createdAt: IN_PERIOD },
  });
  await prisma.lead.create({
    data: { businessId: businessA, name: "Neha", phone: "9876500002", createdAt: IN_PERIOD },
  });
  await prisma.lead.create({
    data: { businessId: businessA, name: "Old", phone: "9876500003", createdAt: LAST_MONTH },
  });

  const call = (duration: number | null, status: CallStatus, createdAt = IN_PERIOD) =>
    prisma.call.create({
      data: { businessId: businessA, leadId: lead.id, agentId: agent.id, status, duration, createdAt },
    });
  await call(61, CallStatus.ENDED);
  await call(120, CallStatus.ENDED);
  await call(null, CallStatus.FAILED);
  await call(900, CallStatus.ENDED, LAST_MONTH);
}

describe("billing", () => {
  before(async () => {
    businessA = await createBusiness("a");
    businessB = await createBusiness("b");
    await seedBusinessA();
  });

  after(async () => {
    await prisma.business.deleteMany({ where: { id: { in: businessIds } } });
    await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
    await prisma.$disconnect();
  });

  it("1. plans load correctly from one config", () => {
    const plans = listPlans();
    assert.deepEqual(plans.map((p) => p.plan), ["STARTER", "GROWTH", "BUSINESS"]);
    for (const plan of plans) {
      assert.deepEqual(Object.keys(plan).sort(), [
        "features",
        "includedAgents",
        "includedLeads",
        "includedMinutes",
        "monthlyPrice",
        "plan",
      ]);
      assert.ok(plan.features.length > 0);
      assert.equal(getPlan(plan.plan), BILLING_PLANS[plan.plan]);
    }
  });

  it("2. Starter plan", () => {
    const starter = getPlan("STARTER");
    assert.equal(starter.monthlyPrice, 599);
    assert.equal(starter.includedMinutes, 50);
    assert.equal(starter.includedLeads, 100);
    assert.equal(starter.includedAgents, 1);
    assert.ok(starter.features.includes("transcripts"));
    assert.equal(formatPlanPrice(starter.monthlyPrice), "₹599");
  });

  it("3. Growth plan", () => {
    const growth = getPlan("GROWTH");
    assert.equal(growth.monthlyPrice, 1999);
    assert.equal(growth.includedMinutes, 200);
    assert.equal(growth.includedLeads, 500);
    assert.equal(growth.includedAgents, 3);
    assert.ok(growth.features.includes("summaries"));
    assert.equal(formatPlanLimit(growth.includedMinutes), "200");
  });

  it("4. Business plan is custom", () => {
    const business = getPlan("BUSINESS");
    assert.equal(business.monthlyPrice, null);
    assert.equal(business.includedMinutes, null);
    assert.equal(business.includedLeads, null);
    assert.equal(business.includedAgents, null);
    assert.equal(formatPlanPrice(business.monthlyPrice), "Custom");
    assert.equal(formatPlanLimit(business.includedLeads), "Custom");
  });

  it("5. usage loads from real calls and leads of the current period", async () => {
    const usage = await getUsageForBusiness(businessA, NOW);
    assert.equal(usage.plan, null);
    assert.equal(usage.hasActiveSubscription, false);
    assert.equal(usage.periodStart.toISOString(), "2026-09-30T18:30:00.000Z");
    assert.equal(usage.periodEnd.toISOString(), "2026-10-31T18:30:00.000Z");
    assert.equal(usage.callsUsed, 3);
    assert.equal(usage.minutesUsed, 4, "181 seconds rounds up to 4 minutes");
    assert.equal(usage.leadsUsed, 2);
    assert.equal(usage.includedMinutes, 0);
    assert.equal(usage.includedLeads, 0);

    await getUsageForBusiness(businessA, NOW);
    const rows = await prisma.billingUsage.findMany({ where: { businessId: businessA } });
    assert.equal(rows.length, 1, "one usage row per billing period");
    assert.deepEqual([rows[0].minutesUsed, rows[0].leadsUsed, rows[0].callsUsed], [4, 2, 3]);
  });

  it("5b. billing period rolls over months and years in the business timezone", () => {
    const december = resolveBillingPeriod(null, "Asia/Kolkata", new Date("2026-12-15T10:00:00Z"));
    assert.equal(december.periodStart.toISOString(), "2026-11-30T18:30:00.000Z");
    assert.equal(december.periodEnd.toISOString(), "2026-12-31T18:30:00.000Z");

    const active = {
      id: "s",
      plan: "GROWTH" as const,
      status: SubscriptionStatus.ACTIVE,
      isActive: true,
      currentPeriodStart: new Date("2026-09-15T00:00:00Z"),
      currentPeriodEnd: new Date("2026-10-15T00:00:00Z"),
      createdAt: NOW,
      cancellationStatus: null,
      cancellationEffectiveAt: null,
      canRequestCancellation: false,
    };
    const period = resolveBillingPeriod(active, "Asia/Kolkata", NOW);
    assert.equal(period.periodStart, active.currentPeriodStart);
    assert.equal(period.periodEnd, active.currentPeriodEnd);
  });

  it("6 & 7. call cost breakdown and total", () => {
    const cost = calculateCallCost({
      durationMinutes: 3,
      telephonyRatePerMinute: 0.5,
      speechProcessingCost: 0.4,
      llmCost: 0.25,
      ttsCost: 0.6,
      storageCost: 0.02,
      infrastructureCost: 0.1,
    });
    assert.deepEqual(cost, {
      telephonyCost: 1.5,
      speechProcessingCost: 0.4,
      llmCost: 0.25,
      ttsCost: 0.6,
      storageCost: 0.02,
      infrastructureCost: 0.1,
      totalCost: 2.87,
    });

    const tiny = calculateCallCost({
      durationMinutes: 3,
      telephonyRatePerMinute: 0.1,
      speechProcessingCost: 0.2,
      llmCost: 0,
      ttsCost: 0,
      storageCost: 0,
      infrastructureCost: 0,
    });
    assert.equal(tiny.totalCost, 0.5, "no floating point leftovers like 0.5000000001");

    assert.equal(sumCallCosts([cost, tiny]).totalCost, 3.37);
    assert.equal(estimatePlanMargin(getPlan("STARTER"), 7), 249, "uses the configured Starter price and minute limit");
    assert.equal(estimatePlanMargin(getPlan("BUSINESS"), 7), null);

    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() =>
        calculateCallCost({
          durationMinutes: bad,
          telephonyRatePerMinute: 1,
          speechProcessingCost: 0,
          llmCost: 0,
          ttsCost: 0,
          storageCost: 0,
          infrastructureCost: 0,
        }),
      );
    }
  });

  it("9. Business A and Business B usage are isolated", async () => {
    const a = await getUsageForBusiness(businessA, NOW);
    const b = await getUsageForBusiness(businessB, NOW);
    assert.deepEqual([b.callsUsed, b.minutesUsed, b.leadsUsed], [0, 0, 0]);
    assert.deepEqual([a.callsUsed, a.minutesUsed, a.leadsUsed], [3, 4, 2]);
    const bRows = await prisma.billingUsage.findMany({ where: { businessId: businessB } });
    assert.deepEqual([bRows[0].callsUsed, bRows[0].leadsUsed], [0, 0]);

    await assert.rejects(getUsageForBusiness("no-such-business", NOW), /Business not found/);
  });

  it("10. pricing cannot be modified", () => {
    const starter = BILLING_PLANS.STARTER as { monthlyPrice: number | null };
    try {
      starter.monthlyPrice = 1;
    } catch {
      // frozen object: assignment throws in strict mode
    }
    assert.equal(getPlan("STARTER").monthlyPrice, 599);
    assert.ok(Object.isFrozen(BILLING_PLANS) && Object.isFrozen(BILLING_PLANS.GROWTH));
    assert.throws(() => (BILLING_PLANS.GROWTH.features as string[]).push("Free calls"));

    for (const route of [plansRoute, usageRoute, subscriptionRoute]) {
      assert.deepEqual(Object.keys(route), ["GET"], "billing API is read-only");
    }

    assert.equal(normalizePlanName("growth"), "GROWTH");
    assert.equal(normalizePlanName("PLATINUM"), null);
  });

  it("11. usage limits", () => {
    assert.equal(isWithinLimit(99, 100), true);
    assert.equal(isWithinLimit(100, 100), false);
    assert.equal(isWithinLimit(95, 100, 6), false);

    assert.equal(minutesRemaining({ minutesUsed: 49, includedMinutes: 50 }), true);
    assert.equal(minutesRemaining({ minutesUsed: 50, includedMinutes: 50 }), false);

    assert.equal(leadCapacity({ leadsUsed: 90, includedLeads: 100 }, 10), true);
    assert.equal(leadCapacity({ leadsUsed: 90, includedLeads: 100 }, 11), false);
    assert.throws(() => leadCapacity({ leadsUsed: 0, includedLeads: 100 }, 0));
    assert.throws(() => leadCapacity({ leadsUsed: 0, includedLeads: 100 }, 1.5));
  });

  it("11b. the active subscription decides the limits", async () => {
    const growth = await createBusiness("growth");
    await subscribe(growth, "growth", SubscriptionStatus.ACTIVE);
    const usage = await getUsageForBusiness(growth, NOW);
    assert.equal(usage.plan, "GROWTH");
    assert.equal(usage.hasActiveSubscription, true);
    assert.equal(usage.includedMinutes, 200);
    assert.equal(usage.includedLeads, 500);

    const cancelled = await createBusiness("cancelled");
    await subscribe(cancelled, "GROWTH", SubscriptionStatus.CANCELLED);
    const fallback = await getUsageForBusiness(cancelled, NOW);
    assert.equal(fallback.plan, null);
    assert.equal(fallback.includedMinutes, 0);
    assert.equal(fallback.includedLeads, 0);
  });

  it("12. Business plan has no fixed (null) limits", async () => {
    const big = await createBusiness("big");
    await subscribe(big, "BUSINESS", SubscriptionStatus.ACTIVE);
    const usage = await getUsageForBusiness(big, NOW);
    assert.equal(usage.plan, "BUSINESS");
    assert.equal(usage.includedMinutes, null);
    assert.equal(usage.includedLeads, null);

    assert.equal(minutesRemaining({ minutesUsed: 1_000_000, includedMinutes: null }), true);
    assert.equal(leadCapacity({ leadsUsed: 1_000_000, includedLeads: null }, 5000), true);
    assert.equal(isWithinLimit(10 ** 9, null), true);
  });

  it("13. an ended period is not entitled and a later period is", async () => {
    assert.equal(
      subscriptionIsEntitled(
        { status: SubscriptionStatus.ACTIVE, currentPeriodEnd: new Date("2026-09-01T00:00:00.000Z") },
        NOW,
      ),
      false,
    );
    assert.equal(
      subscriptionIsEntitled(
        { status: SubscriptionStatus.ACTIVE, currentPeriodEnd: new Date("2026-11-01T00:00:00.000Z") },
        NOW,
      ),
      true,
    );
    assert.equal(
      subscriptionIsEntitled(
        { status: SubscriptionStatus.PAST_DUE, currentPeriodEnd: new Date("2026-11-01T00:00:00.000Z") },
        NOW,
      ),
      false,
    );

    const expired = await createBusiness("expired");
    await prisma.subscription.create({
      data: {
        businessId: expired,
        plan: "GROWTH",
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: new Date("2026-08-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2026-09-01T00:00:00.000Z"),
      },
    });
    const blocked = await getUsageForBusiness(expired, NOW);
    assert.equal(blocked.hasActiveSubscription, false);
    assert.equal(blocked.plan, null);
    assert.equal(blocked.includedMinutes, 0);
    assert.equal(blocked.includedLeads, 0);
    await assert.rejects(requireLeadCapacity(expired, 1, NOW), /Subscribe to a plan/);

    const renewed = await createBusiness("renewed");
    await prisma.subscription.create({
      data: {
        businessId: renewed,
        plan: "STARTER",
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: new Date("2026-10-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2026-11-01T00:00:00.000Z"),
      },
    });
    const open = await getUsageForBusiness(renewed, NOW);
    assert.equal(open.plan, "STARTER");
    assert.equal(open.includedMinutes, 50);
    assert.equal(open.includedLeads, 100);
    await requireLeadCapacity(renewed, 100, NOW);
    await assert.rejects(requireLeadCapacity(renewed, 101, NOW), /no leads left/);
  });

  it("14. unpaid, expired, cancelled, and past-due businesses receive 402", async () => {
    async function assertDenied(businessId: string) {
      await assert.rejects(requireLeadCapacity(businessId, 1, NOW), (error: unknown) => {
        assert.ok(error instanceof ApiError);
        assert.equal(error.status, 402);
        assert.match(error.message, /Subscribe to a plan/);
        return true;
      });
    }

    const unpaid = await createBusiness("unpaid-402");
    await assertDenied(unpaid);

    const expired = await createBusiness("expired-402");
    await prisma.subscription.create({
      data: {
        businessId: expired,
        plan: "GROWTH",
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: new Date("2026-08-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2026-09-01T00:00:00.000Z"),
      },
    });
    await assertDenied(expired);

    const cancelled = await createBusiness("cancelled-402");
    await prisma.subscription.create({
      data: {
        businessId: cancelled,
        plan: "GROWTH",
        status: SubscriptionStatus.CANCELLED,
        currentPeriodStart: new Date("2026-10-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2026-11-01T00:00:00.000Z"),
      },
    });
    await assertDenied(cancelled);

    const pastDue = await createBusiness("past-due-402");
    await prisma.subscription.create({
      data: {
        businessId: pastDue,
        plan: "GROWTH",
        status: SubscriptionStatus.PAST_DUE,
        currentPeriodStart: new Date("2026-10-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2026-11-01T00:00:00.000Z"),
      },
    });
    await assertDenied(pastDue);
  });
});
