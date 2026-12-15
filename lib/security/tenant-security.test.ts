import "@/lib/testing/require-launcher";
/**
 * Multi-tenant security tests for server-side building blocks (real database rows).
 * HTTP-level tests live in tests/security/tenant-isolation.test.ts (npm run test:security).
 * Run with npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CallStatus, FollowUpStatus, Prisma, SubscriptionStatus } from "@prisma/client";
import { ApiError } from "../api/errors";
import { handleApiError, hasValidCronSecret } from "../api/http";
import { findTenantForSession } from "../auth/tenant";
import { prisma } from "../db";
import { processDueFollowUps } from "../followups/process";
import { applyVerifiedVapiWebhook } from "../telephony/sync";
import { callWebhookToken, isValidCallWebhookToken } from "../telephony/webhook-auth";

process.env.AUTH_SECRET ||= "test-secret-for-tenant-security-tests";

const suffix = `tenant-${Date.now()}`;

type Seed = { userId: string; businessId: string; leadId: string; callId: string; providerCallId: string };

async function seedTenant(name: string): Promise<Seed> {
  const user = await prisma.user.create({
    data: { name, email: `${name}-${suffix}@example.com`, passwordHash: "x" },
  });
  const business = await prisma.business.create({
    data: { ownerId: user.id, name: `${name} ${suffix}`, callingDays: "1,2,3,4,5,6,7" },
  });
  const agent = await prisma.agent.create({ data: { businessId: business.id, name: `${name} agent` } });
  const lead = await prisma.lead.create({
    data: {
      businessId: business.id,
      name: `${name} lead`,
      phone: `98${Date.now()}`.slice(0, 12),
      consentStatus: "GRANTED",
      consentAt: new Date("2026-01-01T00:00:00.000Z"),
      consentVersion: "v1",
    },
  });
  const currentPeriodStart = new Date(Date.now() - 60 * 60 * 1000);
  const currentPeriodEnd = new Date(currentPeriodStart);
  currentPeriodEnd.setUTCMonth(currentPeriodEnd.getUTCMonth() + 1);
  await prisma.subscription.create({
    data: { businessId: business.id, plan: "GROWTH", status: SubscriptionStatus.ACTIVE, currentPeriodStart, currentPeriodEnd },
  });
  const providerCallId = `vapi-${name}-${suffix}`;
  const call = await prisma.call.create({
    data: {
      businessId: business.id,
      leadId: lead.id,
      agentId: agent.id,
      providerCallId,
      status: CallStatus.RINGING,
      transcript: `${name} private transcript`,
      recordingUrl: `https://recordings.example/${name}.mp3`,
    },
  });
  return { userId: user.id, businessId: business.id, leadId: lead.id, callId: call.id, providerCallId };
}

function statusUpdate(callaiCallId: string | undefined, providerCallId: string, transcript: string) {
  return {
    message: {
      type: "status-update",
      call: {
        id: providerCallId,
        status: "in-progress",
        ...(callaiCallId ? { metadata: { callaiCallId } } : {}),
      },
      artifact: { transcript },
    },
  };
}

let A: Seed;
let B: Seed;

describe("multi-tenant security", () => {
  before(async () => {
    A = await seedTenant("a");
    B = await seedTenant("b");
  });

  after(async () => {
    await prisma.business.deleteMany({ where: { id: { in: [A.businessId, B.businessId] } } });
    await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
    await prisma.$disconnect();
  });

  it("resource lookups stay inside the caller's business", async () => {
    const [knowledge, appointment, campaign] = await Promise.all([
      prisma.businessKnowledge.create({
        data: { businessId: B.businessId, category: "FEES", title: "Fees", content: "private fees" },
      }),
      prisma.appointment.create({
        data: { businessId: B.businessId, leadId: B.leadId, date: new Date("2026-12-01T00:00:00.000Z") },
      }),
      prisma.campaign.create({
        data: { businessId: B.businessId, agentId: (await prisma.call.findUniqueOrThrow({ where: { id: B.callId } })).agentId, name: "B campaign" },
      }),
    ]);

    const asA = { businessId: A.businessId };
    assert.equal(await prisma.lead.findFirst({ where: { id: B.leadId, ...asA } }), null);
    assert.equal(await prisma.call.findFirst({ where: { id: B.callId, ...asA } }), null);
    assert.equal(await prisma.appointment.findFirst({ where: { id: appointment.id, ...asA } }), null);
    assert.equal(await prisma.campaign.findFirst({ where: { id: campaign.id, ...asA } }), null);
    assert.equal(await prisma.businessKnowledge.findFirst({ where: { id: knowledge.id, ...asA } }), null);

    const agentId = (await prisma.call.findUniqueOrThrow({ where: { id: B.callId } })).agentId;
    const renamed = await prisma.agent.updateMany({
      where: { id: agentId, businessId: A.businessId },
      data: { name: "taken over" },
    });
    assert.equal(renamed.count, 0);
    const agent = await prisma.agent.findUniqueOrThrow({ where: { id: agentId } });
    assert.notEqual(agent.name, "taken over");
    assert.equal(agent.businessId, B.businessId);
  });

  it("tenant comes from the session user's own business only", async () => {
    const own = await findTenantForSession({ userId: A.userId, businessId: A.businessId, sessionVersion: 0 });
    assert.equal(own?.businessId, A.businessId);

    const forged = await findTenantForSession({ userId: A.userId, businessId: B.businessId, sessionVersion: 0 });
    assert.equal(forged, null, "a session that points at another user's business gets no tenant");
  });

  it("webhook tokens are per call and cannot be reused for another call", () => {
    const tokenA = callWebhookToken(A.callId);
    assert.ok(tokenA && tokenA.length === 64);
    assert.notEqual(tokenA, callWebhookToken(B.callId));
    assert.equal(isValidCallWebhookToken(A.callId, tokenA), true);
    assert.equal(isValidCallWebhookToken(B.callId, tokenA), false);
    assert.equal(isValidCallWebhookToken(A.callId, null), false);
    assert.equal(isValidCallWebhookToken(A.callId, `${tokenA!.slice(0, -1)}0`), tokenA!.endsWith("0"));
  });

  it("webhooks without a valid token cannot change another tenant's call", async () => {
    const attacks: Array<[Record<string, unknown>, string | null]> = [
      [statusUpdate(B.callId, B.providerCallId, "hacked"), null],
      [statusUpdate(B.callId, B.providerCallId, "hacked"), "not-a-token"],
      [statusUpdate(B.callId, B.providerCallId, "hacked"), callWebhookToken(A.callId)],
      [statusUpdate(undefined, B.providerCallId, "hacked"), callWebhookToken(A.callId)],
      // valid token for B, but pointing at A's provider call
      [statusUpdate(B.callId, A.providerCallId, "hacked"), callWebhookToken(B.callId)],
      [statusUpdate("does-not-exist", "nope", "hacked"), callWebhookToken("does-not-exist")],
    ];
    for (const [payload, token] of attacks) {
      assert.equal(await applyVerifiedVapiWebhook(payload, token), "unauthorized");
    }

    for (const seed of [A, B]) {
      const call = await prisma.call.findUniqueOrThrow({ where: { id: seed.callId } });
      assert.equal(call.status, CallStatus.RINGING);
      assert.notEqual(call.transcript, "hacked");
    }
  });

  it("webhooks with the call's own token still work", async () => {
    const result = await applyVerifiedVapiWebhook(
      statusUpdate(B.callId, B.providerCallId, "real transcript"),
      callWebhookToken(B.callId),
    );
    assert.equal(result, "applied");
    const call = await prisma.call.findUniqueOrThrow({ where: { id: B.callId } });
    assert.equal(call.status, CallStatus.IN_PROGRESS);
    assert.equal(call.transcript, "real transcript");

    const byProviderId = await applyVerifiedVapiWebhook(
      statusUpdate(undefined, A.providerCallId, "a transcript"),
      callWebhookToken(A.callId),
    );
    assert.equal(byProviderId, "applied");
  });

  it("user-triggered follow-up processing only touches that business", async () => {
    const due = new Date(Date.now() - 60_000);
    const [fA, fB] = await Promise.all(
      [A, B].map((seed) =>
        prisma.followUp.create({
          data: { businessId: seed.businessId, leadId: seed.leadId, scheduledAt: due },
        }),
      ),
    );

    const summary = await processDueFollowUps(new Date(), { businessId: A.businessId });
    assert.equal(summary.scanned, 1);

    const afterA = await prisma.followUp.findUniqueOrThrow({ where: { id: fA.id } });
    const afterB = await prisma.followUp.findUniqueOrThrow({ where: { id: fB.id } });
    assert.ok(afterA.updatedAt > fA.updatedAt, "A's follow-up was processed");
    assert.equal(afterB.status, FollowUpStatus.PENDING, "B's follow-up was not touched");
    assert.equal(afterB.scheduledAt.getTime(), due.getTime());
    assert.equal(afterB.updatedAt.getTime(), fB.updatedAt.getTime());
  });

  it("errors never leak internal details", async () => {
    const logError = console.error;
    console.error = () => {};
    const internal = await handleApiError(new Error("SQLITE_ERROR near Business b-secret"));
    console.error = logError;
    assert.equal(internal.status, 500);
    const body = JSON.stringify(await internal.json());
    assert.doesNotMatch(body, /SQLITE|b-secret/);

    const missing = await handleApiError(
      new Prisma.PrismaClientKnownRequestError("No Lead found", { code: "P2025", clientVersion: "6" }),
    );
    assert.equal(missing.status, 404);

    const expected = await handleApiError(new ApiError(404, "Lead not found"));
    assert.deepEqual(await expected.json(), { ok: false, error: "Lead not found" });
  });

  it("cron secret is required and compared exactly", () => {
    const previous = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "cron-secret-value";
    const req = (value?: string) =>
      new Request("http://x", { headers: value ? { "x-cron-secret": value } : {} });
    assert.equal(hasValidCronSecret(req("cron-secret-value")), true);
    assert.equal(hasValidCronSecret(req("cron-secret-valuX")), false);
    assert.equal(hasValidCronSecret(req("cron")), false);
    assert.equal(hasValidCronSecret(req()), false);
    delete process.env.CRON_SECRET;
    assert.equal(hasValidCronSecret(req("")), false);
    if (previous !== undefined) process.env.CRON_SECRET = previous;
  });
});
