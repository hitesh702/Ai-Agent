import "@/lib/testing/require-launcher";
/**
 * Analytics tests against real database rows (no mocked numbers).
 * Run with npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  AppointmentStatus,
  CallStatus,
  FollowUpStatus,
  LeadStatus,
} from "@prisma/client";
import { ApiError } from "../api/http";
import { prisma } from "../db";
import {
  analyticsQuerySchema,
  calculateAverageCallDuration,
  calculateRate,
  getAnalytics,
  resolveDateRange,
} from "./analytics";
import { formatDuration, formatPercent, hasAnalyticsData } from "./format";

/** Thursday 1 Oct 2026, 12:00 in India. */
const NOW = new Date("2026-10-01T06:30:00.000Z");
const TODAY = new Date("2026-10-01T04:00:00.000Z");
const TODAY_MIDNIGHT = new Date("2026-09-30T18:30:00.000Z");
const YESTERDAY_LATE = new Date("2026-09-30T18:29:00.000Z");
const THREE_DAYS_AGO = new Date("2026-09-28T06:00:00.000Z");
const TWENTY_DAYS_AGO = new Date("2026-09-11T06:00:00.000Z");
const SIXTY_DAYS_AGO = new Date("2026-08-02T06:00:00.000Z");

const suffix = `analytics-${Date.now()}`;
let businessA = "";
let businessB = "";
let emptyBusiness = "";

async function createBusiness(name: string) {
  const owner = await prisma.user.create({
    data: { name, email: `${name}-${suffix}@example.com`, passwordHash: "x" },
  });
  return (
    await prisma.business.create({
      data: { ownerId: owner.id, name: `${name} ${suffix}`, timezone: "Asia/Kolkata" },
    })
  ).id;
}

async function seedBusinessA() {
  const agent = await prisma.agent.create({ data: { businessId: businessA, name: "Priya" } });
  let n = 0;
  const lead = (status: LeadStatus, createdAt: Date) =>
    prisma.lead.create({
      data: { businessId: businessA, name: `Lead ${++n}`, phone: `98765000${10 + n}`, status, createdAt },
    });

  const main = await lead(LeadStatus.INTERESTED, TODAY);
  await lead(LeadStatus.NEW, TODAY);
  await lead(LeadStatus.CONVERTED, TODAY_MIDNIGHT);
  await lead(LeadStatus.NEW, YESTERDAY_LATE);
  await lead(LeadStatus.NOT_INTERESTED, THREE_DAYS_AGO);
  await lead(LeadStatus.INTERESTED, TWENTY_DAYS_AGO);
  await lead(LeadStatus.INTERESTED, SIXTY_DAYS_AGO);

  const call = async (
    createdAt: Date,
    status: CallStatus,
    endedReason: string | null,
    duration: number | null,
    interest?: string,
  ) => {
    const created = await prisma.call.create({
      data: {
        businessId: businessA,
        leadId: main.id,
        agentId: agent.id,
        status,
        endedReason,
        duration,
        createdAt,
      },
    });
    if (interest) await prisma.callResult.create({ data: { callId: created.id, interest } });
  };

  await call(TODAY, CallStatus.ENDED, "customer-ended-call", 120);
  await call(TODAY, CallStatus.ENDED, "customer-did-not-answer", 0);
  await call(TODAY, CallStatus.ENDED, "voicemail", 30);
  await call(TODAY, CallStatus.FAILED, "pipeline-error", null);
  await call(TODAY, CallStatus.ENDED, null, 200, "NOT_INTERESTED");
  await call(TODAY, CallStatus.IN_PROGRESS, null, null);
  await call(THREE_DAYS_AGO, CallStatus.ENDED, "assistant-ended-call", 45);
  await call(TWENTY_DAYS_AGO, CallStatus.ENDED, "customer-ended-call", null);

  const followUp = (status: FollowUpStatus, createdAt: Date) =>
    prisma.followUp.create({
      data: { businessId: businessA, leadId: main.id, scheduledAt: NOW, status, createdAt },
    });
  await followUp(FollowUpStatus.PENDING, TODAY);
  await followUp(FollowUpStatus.CANCELLED, TODAY);
  await followUp(FollowUpStatus.COMPLETED, TWENTY_DAYS_AGO);

  const appointment = (status: AppointmentStatus, createdAt: Date) =>
    prisma.appointment.create({
      data: { businessId: businessA, leadId: main.id, date: NOW, status, createdAt },
    });
  await appointment(AppointmentStatus.SCHEDULED, TODAY);
  await appointment(AppointmentStatus.CANCELLED, TODAY);
  await appointment(AppointmentStatus.CONFIRMED, THREE_DAYS_AGO);
}

async function seedBusinessB() {
  const agent = await prisma.agent.create({ data: { businessId: businessB, name: "Other" } });
  const leads = [];
  for (let i = 0; i < 5; i++) {
    leads.push(
      await prisma.lead.create({
        data: {
          businessId: businessB,
          name: `B ${i}`,
          phone: `91234000${10 + i}`,
          status: LeadStatus.INTERESTED,
          createdAt: TODAY,
        },
      }),
    );
  }
  await prisma.call.create({
    data: {
      businessId: businessB,
      leadId: leads[0].id,
      agentId: agent.id,
      status: CallStatus.ENDED,
      endedReason: "customer-ended-call",
      duration: 600,
      createdAt: TODAY,
    },
  });
  await prisma.appointment.create({
    data: { businessId: businessB, leadId: leads[0].id, date: NOW, createdAt: TODAY },
  });
}

describe("analytics", () => {
  before(async () => {
    businessA = await createBusiness("a");
    businessB = await createBusiness("b");
    emptyBusiness = await createBusiness("empty");
    await seedBusinessA();
    await seedBusinessB();
  });

  after(async () => {
    await prisma.business.deleteMany({ where: { id: { in: [businessA, businessB, emptyBusiness] } } });
    await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
    await prisma.$disconnect();
  });

  it("an empty business shows zeros, never NaN", async () => {
    for (const range of ["today", "7d", "30d"] as const) {
      const { metrics } = await getAnalytics(emptyBusiness, { range }, NOW);
      assert.deepEqual(metrics, {
        totalLeads: 0,
        callsAttempted: 0,
        callsConnected: 0,
        connectionRate: 0,
        interestedLeads: 0,
        followUps: 0,
        appointments: 0,
        conversionRate: 0,
        averageCallDuration: 0,
      });
      assert.equal(hasAnalyticsData(metrics), false);
    }
    assert.equal(formatDuration(0), "0m 0s");
  });

  it("calls: attempted, connected and connection rate (today)", async () => {
    const { metrics } = await getAnalytics(businessA, { range: "today" }, NOW);
    assert.equal(metrics.callsAttempted, 6);
    assert.equal(metrics.callsConnected, 2);
    assert.equal(metrics.connectionRate, 33.3);
  });

  it("leads: total, interested and conversion rate (today)", async () => {
    const { metrics } = await getAnalytics(businessA, { range: "today" }, NOW);
    assert.equal(metrics.totalLeads, 3);
    assert.equal(metrics.interestedLeads, 2);
    assert.equal(metrics.conversionRate, 66.7);
  });

  it("follow-ups and appointments exclude cancelled ones", async () => {
    const { metrics } = await getAnalytics(businessA, { range: "today" }, NOW);
    assert.equal(metrics.followUps, 1);
    assert.equal(metrics.appointments, 1);
  });

  it("average duration uses connected calls with a real duration", async () => {
    const today = await getAnalytics(businessA, { range: "today" }, NOW);
    assert.equal(today.metrics.averageCallDuration, 160);
    assert.equal(formatDuration(today.metrics.averageCallDuration), "2m 40s");

    const month = await getAnalytics(businessA, { range: "30d" }, NOW);
    assert.equal(month.metrics.callsConnected, 4);
    assert.equal(month.metrics.averageCallDuration, 122);
  });

  it("date filters: Today, 7 Days, 30 Days and Custom Range", async () => {
    const today = await getAnalytics(businessA, { range: "today" }, NOW);
    assert.deepEqual(today.range, { type: "today", start: "2026-10-01", end: "2026-10-01", timeZone: "Asia/Kolkata" });

    const week = await getAnalytics(businessA, { range: "7d" }, NOW);
    assert.deepEqual([week.range.start, week.range.end], ["2026-09-25", "2026-10-01"]);
    assert.deepEqual(
      [week.metrics.totalLeads, week.metrics.interestedLeads, week.metrics.conversionRate],
      [5, 2, 40],
    );
    assert.deepEqual(
      [week.metrics.callsAttempted, week.metrics.callsConnected, week.metrics.connectionRate],
      [7, 3, 42.9],
    );
    assert.equal(week.metrics.appointments, 2);

    const month = await getAnalytics(businessA, { range: "30d" }, NOW);
    assert.deepEqual([month.range.start, month.range.end], ["2026-09-02", "2026-10-01"]);
    assert.deepEqual([month.metrics.totalLeads, month.metrics.interestedLeads], [6, 3]);
    assert.deepEqual([month.metrics.callsAttempted, month.metrics.connectionRate], [8, 50]);
    assert.equal(month.metrics.followUps, 2);

    const custom = await getAnalytics(
      businessA,
      { startDate: "2026-08-01", endDate: "2026-08-31" },
      NOW,
    );
    assert.equal(custom.range.type, "custom");
    assert.deepEqual(
      [custom.metrics.totalLeads, custom.metrics.interestedLeads, custom.metrics.conversionRate],
      [1, 1, 100],
    );
    assert.equal(custom.metrics.callsAttempted, 0);
  });

  it("day boundaries follow the business timezone", () => {
    const range = resolveDateRange({ range: "today" }, "Asia/Kolkata", NOW);
    assert.equal(range.from.toISOString(), TODAY_MIDNIGHT.toISOString());
    assert.equal(range.to.toISOString(), "2026-10-01T18:30:00.000Z");
    assert.ok(YESTERDAY_LATE < range.from);
  });

  it("invalid filters are rejected", () => {
    const invalid = [
      { range: "year" },
      { range: "custom" },
      { startDate: "2026-09-01" },
      { startDate: "2026-02-31", endDate: "2026-03-01" },
      { startDate: "01/09/2026", endDate: "2026-09-30" },
    ];
    for (const query of invalid) {
      assert.equal(analyticsQuerySchema.safeParse(query).success, false, JSON.stringify(query));
    }

    for (const query of [
      { startDate: "2026-09-30", endDate: "2026-09-01" },
      { startDate: "2024-01-01", endDate: "2026-01-01" },
    ]) {
      assert.throws(
        () => resolveDateRange(query, "Asia/Kolkata", NOW),
        (error) => error instanceof ApiError && error.status === 400,
      );
    }
  });

  it("one business never sees another business's data", async () => {
    const a = await getAnalytics(businessA, { range: "today" }, NOW);
    const b = await getAnalytics(businessB, { range: "today" }, NOW);
    assert.equal(a.metrics.totalLeads, 3);
    assert.equal(b.metrics.totalLeads, 5);
    assert.equal(b.metrics.callsAttempted, 1);
    assert.equal(b.metrics.averageCallDuration, 600);
    assert.equal(b.metrics.appointments, 1);
    assert.equal(b.metrics.followUps, 0);
    assert.notEqual(a.metrics.averageCallDuration, 600);

    await assert.rejects(
      getAnalytics("no-such-business", { range: "today" }, NOW),
      (error) => error instanceof ApiError && error.status === 404,
    );
  });

  it("rate and duration helpers never return NaN or Infinity", () => {
    assert.equal(calculateRate(0, 0), 0);
    assert.equal(calculateRate(5, 0), 0);
    assert.equal(calculateRate(61, 86), 70.9);
    assert.equal(calculateAverageCallDuration([]), 0);
    assert.equal(calculateAverageCallDuration([null, 0, -5]), 0);
    assert.equal(calculateAverageCallDuration([100, null, 53]), 77);
    assert.equal(formatDuration(154), "2m 34s");
    assert.equal(formatPercent(Number.NaN), "0%");
  });
});
