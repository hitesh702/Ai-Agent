import "@/lib/testing/require-launcher";
/**
 * Dashboard metrics against real MongoDB rows.
 * Run with npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  AppointmentStatus,
  CallStatus,
  FollowUpStatus,
  LeadStatus,
  type PrismaClient,
} from "@prisma/client";
import { ApiError } from "../api/http";
import { prisma } from "../db";
import { dashboardCallStatus, getDashboardData } from "./metrics";

/** Thursday 1 Oct 2026, 12:00 in India. */
const NOW = new Date("2026-10-01T06:30:00.000Z");
const TODAY = new Date("2026-10-01T04:00:00.000Z");
const TODAY_MIDNIGHT = new Date("2026-09-30T18:30:00.000Z");
const YESTERDAY_LATE = new Date("2026-09-30T18:29:00.000Z");

const suffix = `dash-${Date.now()}`;
let businessA = "";
let businessB = "";
let emptyBusiness = "";

function stat(data: Awaited<ReturnType<typeof getDashboardData>>, id: string) {
  const found = data.stats.find((item) => item.id === id);
  assert.ok(found, id);
  return found.value;
}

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

describe("dashboard metrics", () => {
  before(async () => {
    businessA = await createBusiness("a");
    businessB = await createBusiness("b");
    emptyBusiness = await createBusiness("empty");

    const agentA = await prisma.agent.create({ data: { businessId: businessA, name: "Priya" } });
    const interested = await prisma.lead.create({
      data: {
        businessId: businessA,
        name: "Riya A",
        phone: `98111${suffix.slice(-6)}1`,
        status: LeadStatus.INTERESTED,
        createdAt: TODAY,
      },
    });
    await prisma.lead.create({
      data: {
        businessId: businessA,
        name: "New A",
        phone: `98111${suffix.slice(-6)}2`,
        status: LeadStatus.NEW,
        createdAt: TODAY,
      },
    });
    await prisma.lead.create({
      data: {
        businessId: businessA,
        name: "Converted A",
        phone: `98111${suffix.slice(-6)}3`,
        status: LeadStatus.CONVERTED,
        createdAt: YESTERDAY_LATE,
      },
    });
    await prisma.lead.create({
      data: {
        businessId: businessA,
        name: "Cold A",
        phone: `98111${suffix.slice(-6)}4`,
        status: LeadStatus.NOT_INTERESTED,
        createdAt: TODAY,
      },
    });

    const endedToday = await prisma.call.create({
      data: {
        businessId: businessA,
        leadId: interested.id,
        agentId: agentA.id,
        status: CallStatus.ENDED,
        endedReason: "customer-ended-call",
        duration: 125,
        summary: "Asked about the batch.",
        createdAt: NOW,
      },
    });
    await prisma.callResult.create({ data: { callId: endedToday.id, interest: "INTERESTED" } });
    await prisma.call.create({
      data: {
        businessId: businessA,
        leadId: interested.id,
        agentId: agentA.id,
        status: CallStatus.ENDED,
        endedReason: "customer-did-not-answer",
        duration: 0,
        createdAt: TODAY_MIDNIGHT,
      },
    });
    await prisma.call.create({
      data: {
        businessId: businessA,
        leadId: interested.id,
        agentId: agentA.id,
        status: CallStatus.ENDED,
        endedReason: "customer-ended-call",
        duration: 40,
        createdAt: YESTERDAY_LATE,
      },
    });
    await prisma.call.create({
      data: {
        businessId: businessA,
        leadId: interested.id,
        agentId: agentA.id,
        status: CallStatus.FAILED,
        endedReason: "pipeline-error",
        createdAt: TODAY,
      },
    });
    await prisma.call.create({
      data: {
        businessId: businessA,
        leadId: interested.id,
        agentId: agentA.id,
        status: CallStatus.QUEUED,
        createdAt: TODAY,
      },
    });

    await prisma.followUp.create({
      data: {
        businessId: businessA,
        leadId: interested.id,
        scheduledAt: NOW,
        status: FollowUpStatus.PENDING,
        createdAt: TODAY,
      },
    });
    await prisma.followUp.create({
      data: {
        businessId: businessA,
        leadId: interested.id,
        scheduledAt: NOW,
        status: FollowUpStatus.CANCELLED,
        createdAt: TODAY,
      },
    });
    await prisma.appointment.create({
      data: {
        businessId: businessA,
        leadId: interested.id,
        date: NOW,
        status: AppointmentStatus.SCHEDULED,
        createdAt: TODAY,
      },
    });
    await prisma.appointment.create({
      data: {
        businessId: businessA,
        leadId: interested.id,
        date: NOW,
        status: AppointmentStatus.CANCELLED,
        createdAt: TODAY,
      },
    });

    const agentB = await prisma.agent.create({ data: { businessId: businessB, name: "Other" } });
    const leadB = await prisma.lead.create({
      data: {
        businessId: businessB,
        name: "Only B",
        phone: `97111${suffix.slice(-6)}9`,
        status: LeadStatus.INTERESTED,
        createdAt: TODAY,
      },
    });
    await prisma.call.create({
      data: {
        businessId: businessB,
        leadId: leadB.id,
        agentId: agentB.id,
        status: CallStatus.ENDED,
        endedReason: "customer-ended-call",
        duration: 600,
        summary: "Business B only",
        createdAt: TODAY,
      },
    });
    await prisma.followUp.create({
      data: {
        businessId: businessB,
        leadId: leadB.id,
        scheduledAt: NOW,
        status: FollowUpStatus.READY,
      },
    });
    await prisma.appointment.create({
      data: { businessId: businessB, leadId: leadB.id, date: NOW, status: AppointmentStatus.CONFIRMED },
    });
  });

  after(async () => {
    await prisma.business.deleteMany({
      where: { id: { in: [businessA, businessB, emptyBusiness] } },
    });
    await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
    await prisma.$disconnect();
  });

  it("an empty business returns zeros and an empty call list", async () => {
    const data = await getDashboardData(emptyBusiness, { now: NOW });
    assert.equal(stat(data, "total-leads"), 0);
    assert.equal(stat(data, "calls-today"), 0);
    assert.equal(stat(data, "completed-calls"), 0);
    assert.equal(stat(data, "interested"), 0);
    assert.equal(stat(data, "follow-ups"), 0);
    assert.equal(stat(data, "appointments"), 0);
    assert.equal(stat(data, "conversion"), "0%");
    assert.deepEqual(data.recentCalls, []);
    assert.equal(JSON.stringify(data).includes("248"), false);
  });

  it("counts real leads, today's calls, completed calls, and conversion", async () => {
    const data = await getDashboardData(businessA, { now: NOW });
    assert.equal(stat(data, "total-leads"), 4);
    assert.equal(stat(data, "interested"), 2);
    assert.equal(stat(data, "conversion"), "50%");
    assert.equal(stat(data, "calls-today"), 4);
    assert.equal(stat(data, "completed-calls"), 3);
    assert.equal(stat(data, "follow-ups"), 1);
    assert.equal(stat(data, "appointments"), 1);

    const newest = data.recentCalls[0];
    assert.equal(newest.customer, "Riya A");
    assert.equal(newest.callStatus, "Completed");
    assert.equal(newest.leadStatus, "Interested");
    assert.equal(newest.duration, "2m 5s");
    assert.equal(newest.summary, "Asked about the batch.");
    assert.equal(data.recentCalls.some((call) => call.callStatus === "Missed"), true);
    assert.equal(data.recentCalls.some((call) => call.callStatus === "Scheduled"), true);
    assert.equal(data.recentCalls.some((call) => call.customer === "Only B"), false);
  });

  it("keeps another business's records out of the counts", async () => {
    const other = await getDashboardData(businessB, { now: NOW });
    assert.equal(stat(other, "total-leads"), 1);
    assert.equal(stat(other, "calls-today"), 1);
    assert.equal(stat(other, "completed-calls"), 1);
    assert.equal(stat(other, "follow-ups"), 1);
    assert.equal(stat(other, "appointments"), 1);
    assert.equal(stat(other, "conversion"), "100%");
    assert.equal(other.recentCalls.length, 1);
    assert.equal(other.recentCalls[0].customer, "Only B");
    assert.equal(other.recentCalls[0].summary, "Business B only");
  });

  it("rejects a missing business and a missing session id without returning zeros", async () => {
    await assert.rejects(
      getDashboardData(""),
      (error) => error instanceof ApiError && error.status === 401,
    );
    await assert.rejects(
      getDashboardData("no-such-business", { now: NOW }),
      (error) => error instanceof ApiError && error.status === 404,
    );
  });

  it("does not turn a database failure into sample or zero metrics", async () => {
    let counts = 0;
    const db = {
      business: {
        findUnique: async () => {
          throw new Error("mongo down");
        },
      },
      lead: {
        count: async () => {
          counts += 1;
          return 0;
        },
      },
    } as unknown as PrismaClient;

    await assert.rejects(
      getDashboardData(businessA, { now: NOW, db }),
      (error) => error instanceof Error && error.message === "mongo down",
    );
    assert.equal(counts, 0);
  });

  it("drops a recent call whose lead belongs to another business", async () => {
    const db = {
      business: { findUnique: async () => ({ timezone: "Asia/Kolkata" }) },
      lead: { count: async () => 0 },
      call: {
        count: async () => 0,
        findMany: async () => [
          {
            id: "foreign-call",
            businessId: businessA,
            status: CallStatus.ENDED,
            duration: 10,
            summary: "leak",
            endedReason: "customer-ended-call",
            createdAt: TODAY,
            lead: {
              id: "foreign-lead",
              businessId: businessB,
              name: "Only B",
              phone: "90000",
              status: LeadStatus.INTERESTED,
            },
            agent: { name: "Other" },
            result: null,
          },
        ],
      },
      followUp: { count: async () => 0 },
      appointment: { count: async () => 0 },
    } as unknown as PrismaClient;

    const data = await getDashboardData(businessA, { now: NOW, db });
    assert.deepEqual(data.recentCalls, []);
  });

  it("labels finished calls from the existing outcome rules", () => {
    assert.equal(
      dashboardCallStatus({ status: "ENDED", endedReason: "customer-ended-call" }),
      "Completed",
    );
    assert.equal(
      dashboardCallStatus({ status: "ENDED", endedReason: "customer-did-not-answer" }),
      "Missed",
    );
    assert.equal(dashboardCallStatus({ status: "FAILED", endedReason: "pipeline-error" }), "Missed");
    assert.equal(dashboardCallStatus({ status: "QUEUED" }), "Scheduled");
    assert.equal(dashboardCallStatus({ status: "IN_PROGRESS" }), "In Progress");
  });
});
