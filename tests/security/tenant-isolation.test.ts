/**
 * Tenant isolation tests over real HTTP (auth cookies, API routes, pages, webhooks).
 *
 * Business A (attacker) and Business B (victim) are created with real accounts.
 * Every cross-tenant attempt must fail with the normal 401/404 responses and
 * must never show, change or delete Business B's data.
 *
 * Needs the app running:   npm run dev
 * Then run:                npm run test:security
 * Other server:            TEST_BASE_URL=http://localhost:3001 npm run test:security
 */
import "dotenv/config";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CallStatus, SubscriptionStatus } from "@prisma/client";
import { SignJWT } from "jose";
import { prisma } from "../../lib/db";
import { CALL_WEBHOOK_TOKEN_HEADER, callWebhookToken } from "../../lib/telephony/webhook-auth";

const BASE = (process.env.TEST_BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const run = Date.now();
const PASSWORD = "Passw0rd!234";
/** The dev server compiles a route on its first request, which can take a while. */
const REQUEST_TIMEOUT_MS = 120_000;
/** Own IP per run so webhook-failure limits from earlier runs do not interfere. */
const TEST_IP = `198.51.100.${run % 250}`;

type Tenant = {
  cookie: string;
  userId: string;
  businessId: string;
  businessName: string;
  leadId: string;
  leadName: string;
  leadPhone: string;
  agentId: string;
  callId: string;
  transcript: string;
  recordingUrl: string;
  knowledgeId: string;
  appointmentId: string;
  campaignId: string;
  followUpId: string;
};

type Res = { status: number; text: string; json: { ok?: boolean; data?: unknown; error?: string } | null };

async function http(
  method: string,
  path: string,
  opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Res> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      "x-forwarded-for": TEST_IP,
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...opts.headers,
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // pages return HTML
  }
  return { status: res.status, text, json };
}

async function register(label: string) {
  const businessName = `Business ${label} ${run}`;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: `Owner ${label}`,
      email: `e2e-tenant-${label.toLowerCase()}-${run}@example.com`,
      password: PASSWORD,
      businessName,
    }),
  });
  assert.equal(res.status, 201, `register ${label}`);
  const body = (await res.json()) as { data: { user: { id: string }; business: { id: string } } };
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { cookie, userId: body.data.user.id, businessId: body.data.business.id, businessName };
}

/** Paid access for tests that create leads. Production routes still enforce the subscription. */
async function grantActiveSubscription(businessId: string) {
  const currentPeriodStart = new Date(Date.now() - 60 * 60 * 1000);
  const currentPeriodEnd = new Date(currentPeriodStart);
  currentPeriodEnd.setUTCMonth(currentPeriodEnd.getUTCMonth() + 1);
  await prisma.subscription.create({
    data: {
      businessId,
      plan: "GROWTH",
      status: SubscriptionStatus.ACTIVE,
      currentPeriodStart,
      currentPeriodEnd,
    },
  });
}

async function seed(label: string): Promise<Tenant> {
  const account = await register(label);
  const businessId = account.businessId;
  const leadName = `Lead${label} Secretname ${run}`;
  const leadPhone = `+9198${String(run).slice(-6)}${label === "A" ? "11" : "22"}`;
  const agent = await prisma.agent.create({ data: { businessId, name: `Agent ${label}` } });
  const lead = await prisma.lead.create({ data: { businessId, name: leadName, phone: leadPhone } });
  if (label === "B") {
    await prisma.lead.create({ data: { businessId, name: `Second ${label}`, phone: `${leadPhone}9` } });
  }
  const transcript = `TRANSCRIPT-${label}-${run} customer shared private details`;
  const recordingUrl = `https://recordings.example/${label}-${run}.mp3`;
  const call = await prisma.call.create({
    data: {
      businessId,
      leadId: lead.id,
      agentId: agent.id,
      providerCallId: `vapi-${label}-${run}`,
      status: CallStatus.ENDED,
      duration: 125,
      transcript,
      recordingUrl,
      summary: `SUMMARY-${label}-${run}`,
    },
  });
  const knowledge = await prisma.businessKnowledge.create({
    data: { businessId, category: "FEES", title: `Fees ${label}`, content: `KNOWLEDGE-${label}-${run}` },
  });
  const appointment = await prisma.appointment.create({
    data: { businessId, leadId: lead.id, date: new Date(Date.now() + 3 * 86_400_000), type: "demo" },
  });
  const campaign = await prisma.campaign.create({
    data: { businessId, agentId: agent.id, name: `Campaign ${label}`, leads: { create: [{ leadId: lead.id }] } },
  });
  const followUp = await prisma.followUp.create({
    data: { businessId, leadId: lead.id, scheduledAt: new Date(Date.now() - 60_000) },
  });
  await grantActiveSubscription(businessId);
  return {
    ...account,
    leadId: lead.id,
    leadName,
    leadPhone,
    agentId: agent.id,
    callId: call.id,
    transcript,
    recordingUrl,
    knowledgeId: knowledge.id,
    appointmentId: appointment.id,
    campaignId: campaign.id,
    followUpId: followUp.id,
  };
}

let A: Tenant;
let B: Tenant;

/** Nothing from Business B may appear in a response that Business A receives. */
function assertNoLeak(res: Res, where: string) {
  for (const secret of [B.businessName, B.leadName, B.leadPhone, B.transcript, B.recordingUrl, `KNOWLEDGE-B-${run}`, `SUMMARY-B-${run}`]) {
    assert.ok(!res.text.includes(secret), `${where} leaked "${secret}"`);
  }
}

function assertNotFound(res: Res, where: string) {
  assert.equal(res.status, 404, `${where} should be 404, got ${res.status}: ${res.text.slice(0, 200)}`);
  assertNoLeak(res, where);
}

/**
 * Dashboard pages with a loading.tsx are streamed, so Next.js has already sent
 * status 200 when notFound() runs and renders the not-found UI instead
 * (documented in node_modules/next/dist/docs/.../not-found.md).
 */
function assertPageHidden(res: Res, where: string) {
  const streamedNotFound = res.status === 200 && res.text.includes("NEXT_HTTP_ERROR_FALLBACK;404");
  assert.ok(res.status === 404 || streamedNotFound, `${where} should be not-found, got ${res.status}`);
  assertNoLeak(res, where);
}

async function assertBUntouched() {
  const [lead, call, agent, knowledge, appointment, campaign, followUp, business] = await Promise.all([
    prisma.lead.findUnique({ where: { id: B.leadId } }),
    prisma.call.findUnique({ where: { id: B.callId } }),
    prisma.agent.findUnique({ where: { id: B.agentId } }),
    prisma.businessKnowledge.findUnique({ where: { id: B.knowledgeId } }),
    prisma.appointment.findUnique({ where: { id: B.appointmentId } }),
    prisma.campaign.findUnique({ where: { id: B.campaignId } }),
    prisma.followUp.findUnique({ where: { id: B.followUpId } }),
    prisma.business.findUnique({ where: { id: B.businessId } }),
  ]);
  assert.equal(lead?.name, B.leadName);
  assert.equal(lead?.status, "NEW");
  assert.equal(call?.transcript, B.transcript);
  assert.equal(call?.recordingUrl, B.recordingUrl);
  assert.equal(call?.status, CallStatus.ENDED);
  assert.equal(agent?.name, "Agent B");
  assert.equal(knowledge?.content, `KNOWLEDGE-B-${run}`);
  assert.equal(appointment?.status, "SCHEDULED");
  assert.equal(campaign?.status, "DRAFT");
  assert.equal(followUp?.status, "PENDING");
  assert.equal(business?.name, B.businessName);
}

describe("tenant isolation over HTTP", () => {
  before(async () => {
    try {
      await fetch(`${BASE}/login`, { redirect: "manual" });
    } catch {
      throw new Error(`The app is not reachable at ${BASE}. Start it with "npm run dev" first.`);
    }
    A = await seed("A");
    B = await seed("B");
  });

  after(async () => {
    const users = await prisma.user.findMany({
      where: { email: { startsWith: "e2e-tenant-", endsWith: `-${run}@example.com` } },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    await prisma.business.deleteMany({ where: { ownerId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });

  it("1. Business A can access its own leads", async () => {
    const res = await http("GET", "/api/leads", { cookie: A.cookie });
    assert.equal(res.status, 200);
    const ids = (res.json?.data as Array<{ id: string }>).map((l) => l.id);
    assert.ok(ids.includes(A.leadId));
    assert.ok(!ids.includes(B.leadId));
    assertNoLeak(res, "GET /api/leads");
    assert.equal((await http("GET", `/api/leads/${A.leadId}`, { cookie: A.cookie })).status, 200);
  });

  it("2. Business A cannot access Business B leads", async () => {
    assertNotFound(await http("GET", `/api/leads/${B.leadId}`, { cookie: A.cookie }), "GET lead");
    assertNotFound(await http("GET", `/dashboard/leads/${B.leadId}`, { cookie: A.cookie }), "lead page");
  });

  it("3. Business A can access its own calls", async () => {
    const list = await http("GET", "/api/calls", { cookie: A.cookie });
    const ids = (list.json?.data as Array<{ id: string }>).map((c) => c.id);
    assert.ok(ids.includes(A.callId) && !ids.includes(B.callId));
    const own = await http("GET", `/api/calls/${A.callId}`, { cookie: A.cookie });
    assert.equal(own.status, 200);
    assert.ok(own.text.includes(A.transcript));
    assert.ok(own.text.includes(`/api/calls/${A.callId}/recording`), "recording goes through the authenticated route");
    assert.ok(!own.text.includes(A.recordingUrl), "the provider recording URL is never sent to the browser");
    assertNotFound(await http("GET", `/api/calls/${B.callId}/recording`, { cookie: A.cookie }), "B recording");
  });

  it("4. Business A cannot access Business B calls", async () => {
    assertNotFound(await http("GET", `/api/calls/${B.callId}`, { cookie: A.cookie }), "GET call");
    assertNotFound(await http("GET", `/dashboard/calls/${B.callId}`, { cookie: A.cookie }), "call page");
  });

  it("5 & 6. Business B transcripts, recordings and summaries never reach Business A", async () => {
    for (const path of ["/api/calls", "/api/leads", "/api/campaigns", "/api/appointments", "/dashboard/calls", "/dashboard/leads"]) {
      assertNoLeak(await http("GET", path, { cookie: A.cookie }), path);
    }
  });

  it("7. Business A cannot see, change or delete Business B agents", async () => {
    const list = await http("GET", "/api/agents", { cookie: A.cookie });
    assert.ok(!(list.json?.data as Array<{ id: string }>).some((a) => a.id === B.agentId));
    assertNotFound(await http("PUT", `/api/agents/${B.agentId}`, { cookie: A.cookie, body: { name: "Hijacked" } }), "PUT agent");
    assertNotFound(await http("DELETE", `/api/agents/${B.agentId}`, { cookie: A.cookie }), "DELETE agent");
    assertNotFound(await http("GET", `/dashboard/agents/${B.agentId}`, { cookie: A.cookie }), "agent page");
  });

  it("8. Business A cannot access Business B appointments", async () => {
    const list = await http("GET", "/api/appointments", { cookie: A.cookie });
    assert.ok(!(list.json?.data as Array<{ id: string }>).some((a) => a.id === B.appointmentId));
    assertNotFound(await http("GET", `/api/appointments/${B.appointmentId}`, { cookie: A.cookie }), "GET appointment");
    assertNotFound(await http("PUT", `/api/appointments/${B.appointmentId}`, { cookie: A.cookie, body: { status: "CONFIRMED" } }), "PUT appointment");
    assertNotFound(await http("DELETE", `/api/appointments/${B.appointmentId}`, { cookie: A.cookie }), "DELETE appointment");
    assertPageHidden(await http("GET", `/dashboard/appointments/${B.appointmentId}`, { cookie: A.cookie }), "appointment page");
  });

  it("9. Business A cannot access Business B billing", async () => {
    const usage = await http("GET", `/api/billing/usage?businessId=${B.businessId}`, { cookie: A.cookie });
    assert.equal(usage.status, 200);
    const u = usage.json?.data as { plan: string | null; leadsUsed: number; callsUsed: number; minutesUsed: number };
    assert.deepEqual(
      [u.plan, u.leadsUsed, u.callsUsed, u.minutesUsed],
      ["GROWTH", 1, 1, 3],
      "A sees its own subscription, and B's businessId does not change the counts",
    );

    const [aSub, bSub] = await Promise.all([
      prisma.subscription.findFirstOrThrow({ where: { businessId: A.businessId }, orderBy: { createdAt: "desc" } }),
      prisma.subscription.findFirstOrThrow({ where: { businessId: B.businessId }, orderBy: { createdAt: "desc" } }),
    ]);
    const sub = await http("GET", `/api/billing/subscription?businessId=${B.businessId}`, { cookie: A.cookie });
    const seen = sub.json?.data as { plan: string | null; subscription: { id: string } | null };
    assert.equal(seen.plan, "GROWTH");
    assert.equal(seen.subscription?.id, aSub.id, "A sees its own subscription");
    assert.notEqual(seen.subscription?.id, bSub.id, "B's GROWTH subscription is not visible");

    const bUsage = await http("GET", "/api/billing/usage", { cookie: B.cookie });
    assert.equal((bUsage.json?.data as { leadsUsed: number }).leadsUsed, 2);
  });

  it("knowledge, campaigns and follow-ups are isolated too", async () => {
    const knowledge = await http("GET", "/api/knowledge", { cookie: A.cookie });
    assertNoLeak(knowledge, "GET /api/knowledge");
    assertNotFound(await http("PUT", `/api/knowledge/${B.knowledgeId}`, { cookie: A.cookie, body: { content: "pwned" } }), "PUT knowledge");
    assertNotFound(await http("DELETE", `/api/knowledge/${B.knowledgeId}`, { cookie: A.cookie }), "DELETE knowledge");

    assertNotFound(await http("GET", `/api/campaigns/${B.campaignId}`, { cookie: A.cookie }), "GET campaign");
    for (const action of ["ready", "pause", "resume"]) {
      assertNotFound(await http("POST", `/api/campaigns/${B.campaignId}/${action}`, { cookie: A.cookie }), `campaign ${action}`);
    }
    assertNotFound(await http("POST", `/api/campaigns/${B.campaignId}/start`, { cookie: A.cookie, body: { confirm: true } }), "campaign start");
    assertPageHidden(await http("GET", `/dashboard/campaigns/${B.campaignId}`, { cookie: A.cookie }), "campaign page");

    assertNotFound(await http("DELETE", `/api/followups/${B.followUpId}`, { cookie: A.cookie }), "DELETE follow-up");
    assertNotFound(await http("PATCH", `/api/followups/${B.followUpId}`, { cookie: A.cookie, body: { scheduledAt: "2030-01-01T10:00:00Z" } }), "PATCH follow-up");
    const byLead = await http("GET", `/api/followups?leadId=${B.leadId}`, { cookie: A.cookie });
    assert.deepEqual(byLead.json?.data, []);

    const processed = await http("POST", "/api/followups/process", { cookie: A.cookie });
    assert.equal(processed.status, 200);
    assert.equal((processed.json?.data as { scope: string }).scope, "authenticated");
  });

  it("10. Business A cannot update Business B data", async () => {
    assertNotFound(await http("PUT", `/api/leads/${B.leadId}`, { cookie: A.cookie, body: { name: "Hijacked", status: "CONVERTED" } }), "PUT lead");
    await assertBUntouched();
  });

  it("11. Business A cannot delete Business B data", async () => {
    assertNotFound(await http("DELETE", `/api/leads/${B.leadId}`, { cookie: A.cookie }), "DELETE lead");
    await assertBUntouched();
  });

  it("12. Business A cannot create data under Business B by sending businessId", async () => {
    const idor = { businessId: B.businessId };

    const lead = await http("POST", "/api/leads", { cookie: A.cookie, body: { ...idor, name: "Idor Lead", phone: "+919000000001" } });
    assert.equal(lead.status, 201);
    const leadRow = await prisma.lead.findUniqueOrThrow({ where: { id: (lead.json?.data as { id: string }).id } });
    assert.equal(leadRow.businessId, A.businessId, "server assigned A's business, ignoring the body");

    const agent = await http("POST", "/api/agents", { cookie: A.cookie, body: { ...idor, name: "Idor Agent" } });
    assert.equal((await prisma.agent.findUniqueOrThrow({ where: { id: (agent.json?.data as { id: string }).id } })).businessId, A.businessId);

    const item = await http("POST", "/api/knowledge", { cookie: A.cookie, body: { ...idor, category: "FAQS", title: "Idor", content: "x" } });
    assert.equal((await prisma.businessKnowledge.findUniqueOrThrow({ where: { id: (item.json?.data as { id: string }).id } })).businessId, A.businessId);

    const renamed = await http("PUT", "/api/business", { cookie: A.cookie, body: { ...idor, name: `Business A renamed ${run}` } });
    assert.equal((renamed.json?.data as { id: string }).id, A.businessId);

    // B's records used as references are rejected as not found.
    assertNotFound(await http("POST", "/api/appointments", { cookie: A.cookie, body: { leadId: B.leadId, date: "2030-01-07", time: "11:00", appointmentType: "demo" } }), "book for B lead");
    assertNotFound(await http("POST", "/api/followups", { cookie: A.cookie, body: { leadId: B.leadId, scheduledAt: "2030-01-07T10:00:00Z" } }), "follow-up for B lead");
    assertNotFound(await http("POST", "/api/campaigns", { cookie: A.cookie, body: { name: "Idor campaign", agentId: B.agentId, leadIds: [] } }), "campaign with B agent");
    const start = await http("POST", "/api/calls/start", { cookie: A.cookie, body: { agentId: B.agentId, leadId: B.leadId } });
    assert.ok([404, 503].includes(start.status), `start call with B ids: ${start.status}`);
    assertNoLeak(start, "start call");

    assert.equal(await prisma.lead.count({ where: { businessId: B.businessId } }), 2);
    assert.equal(await prisma.call.count({ where: { businessId: B.businessId } }), 1);
    await assertBUntouched();
  });

  it("13. Unauthenticated users cannot access tenant data", async () => {
    const paths = [
      "/api/leads", `/api/leads/${B.leadId}`, "/api/calls", `/api/calls/${B.callId}`, "/api/agents",
      "/api/appointments", `/api/appointments/${B.appointmentId}`, "/api/knowledge", "/api/campaigns",
      "/api/business", "/api/analytics", "/api/billing/usage", "/api/billing/subscription", "/api/billing/plans",
    ];
    const garbage = "callai_session=not-a-real-token";
    const wrongSecret = await new SignJWT({ userId: B.userId, email: "x", name: "x", businessId: B.businessId })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("attacker-guessed-secret-123456"));

    for (const path of paths) {
      for (const cookie of [undefined, garbage, `callai_session=${wrongSecret}`]) {
        const res = await http("GET", path, { cookie });
        assert.equal(res.status, 401, `${path} with ${cookie ? "bad cookie" : "no cookie"}: ${res.status}`);
        assertNoLeak(res, path);
      }
    }
    const page = await http("GET", `/dashboard/calls/${B.callId}`);
    assert.equal(page.status, 307);
    assertNoLeak(page, "call page signed out");
  });

  it("a valid session pointing at another user's business is refused", async () => {
    const secret = process.env.AUTH_SECRET;
    assert.ok(secret, "AUTH_SECRET must be in .env to run this check");
    const forged = await new SignJWT({ userId: A.userId, email: "x", name: "x", businessId: B.businessId })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode(secret));
    const res = await http("GET", "/api/leads", { cookie: `callai_session=${forged}` });
    assert.equal(res.status, 403);
    assertNoLeak(res, "forged session");
  });

  it("webhooks cannot change another tenant's call, but real ones still work", async () => {
    const payload = {
      message: {
        type: "status-update",
        call: { id: `vapi-B-${run}`, status: "in-progress", metadata: { callaiCallId: B.callId } },
        artifact: { transcript: "hacked transcript" },
      },
    };
    for (const route of ["/api/webhooks/call-status", "/api/webhooks/transcript", "/api/webhooks/call", "/api/webhooks/vapi"]) {
      for (const token of [undefined, "forged", callWebhookToken(A.callId)!]) {
        const res = await http("POST", route, {
          body: payload,
          headers: token ? { [CALL_WEBHOOK_TOKEN_HEADER]: token } : {},
        });
        assert.equal(res.status, 401, `${route} token=${token ? "bad" : "none"}`);
      }
    }
    await assertBUntouched();

    const real = await http("POST", "/api/webhooks/call-status", {
      body: {
        message: {
          type: "status-update",
          call: { id: `vapi-A-${run}`, status: "ended", metadata: { callaiCallId: A.callId } },
        },
      },
      headers: { [CALL_WEBHOOK_TOKEN_HEADER]: callWebhookToken(A.callId)! },
    });
    assert.equal(real.status, 200, real.text);
  });
});
