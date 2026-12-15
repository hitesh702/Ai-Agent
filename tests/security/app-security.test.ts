import "@/lib/testing/require-launcher";
/**
 * Phase 23 security tests over real HTTP.
 * Tenant isolation (Business A vs Business B) is in tenant-isolation.test.ts.
 *
 * Run with npm run test:security against the launcher-owned HTTP server.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CallStatus, SubscriptionStatus } from "@prisma/client";
import { prisma } from "../../lib/db";
import { CALL_WEBHOOK_TOKEN_HEADER, callWebhookToken } from "../../lib/telephony/webhook-auth";

const BASE = process.env.TEST_BASE_URL;
if (!BASE) throw new Error("Missing isolated HTTP server");
const run = Date.now();
const PASSWORD = "Passw0rd!234";
const REQUEST_TIMEOUT_MS = 120_000;
const ipFor = (n: number) => `203.0.113.${(run + n) % 250}`;
const emailFor = (label: string) => `e2e-sec-${label}-${run}@example.com`;

type Res = { status: number; text: string; headers: Headers; json: { ok?: boolean; data?: unknown; error?: string } | null };

async function http(
  method: string,
  path: string,
  opts: { cookie?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> } = {},
): Promise<Res> {
  const body = opts.rawBody ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined);
  const res = await fetch(`${BASE}${path}`, {
    method,
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...opts.headers,
    },
    body,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // HTML page
  }
  return { status: res.status, text, headers: res.headers, json };
}

function cookieFrom(res: Response | Res): string {
  return res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

async function register(label: string) {
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: `Owner ${label}`, email: emailFor(label), password: PASSWORD, businessName: `Sec ${label} ${run}` }),
  });
  const text = await res.text();
  assert.equal(res.status, 201, text);
  const data = JSON.parse(text).data as { user: { id: string }; business: { id: string } };
  return { cookie: cookieFrom(res), text, userId: data.user.id, businessId: data.business.id };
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

function assertNoPassword(res: Res, where: string) {
  assert.ok(!/passwordHash|"password"/.test(res.text), `${where} returned a password field`);
  assert.ok(!/\$2[aby]\$\d\d\$/.test(res.text), `${where} returned a bcrypt hash`);
}

let owner: Awaited<ReturnType<typeof register>>;
let callId: string;
let leadId: string;

describe("application security over HTTP", () => {
  before(async () => {
    try {
      await fetch(`${BASE}/login`, { redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch {
      throw new Error(`The app is not reachable at ${BASE}.`);
    }
    owner = await register("owner");
    await grantActiveSubscription(owner.businessId);
    const agent = await prisma.agent.create({ data: { businessId: owner.businessId, name: "Sec Agent" } });
    const lead = await prisma.lead.create({ data: { businessId: owner.businessId, name: "Sec Lead", phone: "+919811100000" } });
    const call = await prisma.call.create({
      data: {
        businessId: owner.businessId,
        agentId: agent.id,
        leadId: lead.id,
        providerCallId: `vapi-sec-${run}`,
        status: CallStatus.RINGING,
      },
    });
    callId = call.id;
    leadId = lead.id;
  });

  after(async () => {
    const users = await prisma.user.findMany({ where: { email: { startsWith: "e2e-sec-", endsWith: `-${run}@example.com` } }, select: { id: true } });
    const ids = users.map((u) => u.id);
    await prisma.business.deleteMany({ where: { ownerId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.rateLimit.deleteMany({ where: { key: { contains: `-${run}@example.com` } } });
    await prisma.$disconnect();
  });

  it("1. unauthenticated users cannot use protected APIs", async () => {
    for (const path of ["/api/leads", "/api/calls", `/api/calls/${callId}/recording`, "/api/agents", "/api/appointments", "/api/billing/usage", "/api/analytics"]) {
      const res = await http("GET", path);
      assert.equal(res.status, 401, path);
      assert.equal(res.json?.error, "Unauthorized");
    }
    const page = await http("GET", "/dashboard/leads");
    assert.equal(page.status, 307, "dashboard redirects to login");
  });

  it("2. invalid credentials are rejected with the same message for unknown emails", async () => {
    const wrong = await http("POST", "/api/auth/login", { body: { email: emailFor("owner"), password: "not-the-password" }, headers: { "x-forwarded-for": ipFor(1) } });
    const unknown = await http("POST", "/api/auth/login", { body: { email: emailFor("nobody"), password: "whatever123" }, headers: { "x-forwarded-for": ipFor(1) } });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.text, unknown.text, "no account enumeration through the error");
    assert.equal(wrong.headers.get("set-cookie"), null);
  });

  it("3. passwords and hashes are never returned", async () => {
    assertNoPassword({ status: 201, text: owner.text, headers: new Headers(), json: null }, "register");
    const login = await http("POST", "/api/auth/login", { body: { email: emailFor("owner"), password: PASSWORD }, headers: { "x-forwarded-for": ipFor(2) } });
    assert.equal(login.status, 200);
    assertNoPassword(login, "login");
    const cookie = login.headers.get("set-cookie") ?? "";
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=lax/i);
    assert.match(cookie, /Path=\//);
    for (const path of ["/api/business", "/api/leads", "/api/calls", "/api/agents"]) {
      assertNoPassword(await http("GET", path, { cookie: owner.cookie }), path);
    }
  });

  it("13. invalid request bodies are rejected before the database", async () => {
    const badPhone = await http("POST", "/api/leads", { cookie: owner.cookie, body: { name: "Asha", phone: "call me maybe" } });
    assert.equal(badPhone.status, 400);
    const badJson = await http("POST", "/api/leads", { cookie: owner.cookie, rawBody: "{not json" });
    assert.equal(badJson.status, 400);
    const huge = await http("POST", "/api/leads", { cookie: owner.cookie, body: { name: "Asha", phone: "+919800000000", notes: "x".repeat(150_000) } });
    assert.equal(huge.status, 413);
    const badDate = await http("POST", "/api/leads", { cookie: owner.cookie, body: { name: "Asha", phone: "+919800000000", followUpAt: "someday" } });
    assert.equal(badDate.status, 400);
  });

  it("14. invalid IDs are rejected", async () => {
    for (const path of ["/api/leads/bad'id", "/api/calls/a%20b", "/api/agents/x%3Bdrop", `/api/appointments/${"a".repeat(80)}`]) {
      const method = path.startsWith("/api/agents") ? "DELETE" : "GET";
      const res = await http(method, path, { cookie: owner.cookie });
      assert.equal(res.status, 400, path);
      assert.equal(res.json?.error, "Invalid id");
    }
  });

  it("15. invalid enum values are rejected", async () => {
    const lead = await http("PUT", `/api/leads/${leadId}`, { cookie: owner.cookie, body: { status: "HACKED" } });
    assert.equal(lead.status, 400);
    const agent = await http("POST", "/api/agents", { cookie: owner.cookie, body: { name: "Agent X", language: "KLINGON" } });
    assert.equal(agent.status, 400);
    assert.equal((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).status, "NEW");
  });

  it("16. repeated logins and registrations are rate-limited", async () => {
    const email = emailFor("brute");
    let last: Res | null = null;
    for (let i = 0; i < 11; i += 1) {
      last = await http("POST", "/api/auth/login", { body: { email, password: `guess-${i}-password` }, headers: { "x-forwarded-for": ipFor(3) } });
    }
    assert.equal(last?.status, 429, "11th login for the same email is blocked");
    assert.ok(Number(last?.headers.get("retry-after")) > 0, "Retry-After header");

    const ip = ipFor(4);
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await http("POST", "/api/auth/register", {
        body: { name: "Spam", email: emailFor("owner"), password: PASSWORD, businessName: "Spam Inc" },
        headers: { "x-forwarded-for": ip },
      });
      statuses.push(res.status);
    }
    // The original registration already used one email slot. Spoofed
    // X-Forwarded-For is not a client IP, so the per-email limit of 3 applies.
    assert.deepEqual(statuses, [409, 409, 429, 429, 429, 429]);
  });

  it("CSRF: cross-site writes are blocked, same-origin writes work", async () => {
    const before = await prisma.lead.count({ where: { businessId: owner.businessId } });
    const evil = await http("POST", "/api/leads", {
      cookie: owner.cookie,
      body: { name: "CSRF Lead", phone: "+919800000001" },
      headers: { origin: "https://evil.example" },
    });
    assert.equal(evil.status, 403);
    assert.equal(await prisma.lead.count({ where: { businessId: owner.businessId } }), before);

    const same = await http("POST", "/api/leads", {
      cookie: owner.cookie,
      body: { name: "Same Origin Lead", phone: "+919800000002" },
      headers: { origin: BASE },
    });
    assert.equal(same.status, 201);
  });

  it("17-19. webhooks need the call's own token", async () => {
    const body = { message: { type: "status-update", call: { id: `vapi-sec-${run}`, status: "in-progress", metadata: { callaiCallId: callId } } } };
    const headers = { "x-forwarded-for": ipFor(5) };

    const missing = await http("POST", "/api/webhooks/call-status", { body, headers });
    assert.equal(missing.status, 401, "missing token");
    const invalid = await http("POST", "/api/webhooks/call-status", { body, headers: { ...headers, [CALL_WEBHOOK_TOKEN_HEADER]: "0".repeat(64) } });
    assert.equal(invalid.status, 401, "invalid token");
    const malformed = await http("POST", "/api/webhooks/call-status", { rawBody: "[1,2,3]", headers });
    assert.equal(malformed.status, 400, "malformed payload");
    assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: callId } })).status, CallStatus.RINGING);

    const valid = await http("POST", "/api/webhooks/call-status", { body, headers: { ...headers, [CALL_WEBHOOK_TOKEN_HEADER]: callWebhookToken(callId)! } });
    assert.equal(valid.status, 200, valid.text);
    assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: callId } })).status, CallStatus.IN_PROGRESS);
  });

  it("20. secret environment values never reach API responses or browser bundles", async () => {
    const secrets = ["AUTH_SECRET", "VAPI_API_KEY", "OPENAI_API_KEY", "CRON_SECRET", "DATABASE_URL", "VAPI_PHONE_NUMBER_ID"]
      .map((name) => [name, process.env[name]?.trim()] as const)
      .filter((entry): entry is readonly [string, string] => Boolean(entry[1] && entry[1].length >= 8));
    assert.ok(secrets.some(([name]) => name === "AUTH_SECRET"), "The launcher must set AUTH_SECRET");

    const pages = [];
    for (const path of ["/api/business", "/api/leads", "/api/calls", "/api/agents", "/api/billing/usage", "/api/billing/plans", "/api/knowledge"]) {
      pages.push(await http("GET", path, { cookie: owner.cookie }));
    }
    const login = await http("GET", "/login");
    const dashboard = await http("GET", "/dashboard", { cookie: owner.cookie });
    pages.push(login, dashboard);

    const scripts = new Set<string>();
    for (const page of [login, dashboard]) {
      for (const match of page.text.matchAll(/\/_next\/static\/[^"'\s)]+\.js/g)) scripts.add(match[0]);
    }
    assert.ok(scripts.size > 0, "found client bundles to scan");
    for (const src of scripts) pages.push(await http("GET", src));

    for (const res of pages) {
      for (const [name, value] of secrets) {
        assert.ok(!res.text.includes(value), `${name} value leaked`);
      }
    }
  });

  it("21. user-generated text is escaped in rendered pages", async () => {
    const payload = `<script>alert("xss-${run}")</script>`;
    const created = await http("POST", "/api/leads", { cookie: owner.cookie, body: { name: payload, phone: "+919800000003", notes: `<img src=x onerror=alert(${run})>` } });
    assert.equal(created.status, 201);
    const id = (created.json?.data as { id: string }).id;

    const page = await http("GET", `/dashboard/leads/${id}`, { cookie: owner.cookie });
    assert.equal(page.status, 200);
    assert.ok(!page.text.includes(payload), "raw script tag rendered");
    assert.ok(!page.text.includes(`<img src=x onerror=alert(${run})>`), "raw img tag rendered");
    assert.ok(page.text.includes(`&lt;script&gt;alert(`), "rendered as text");
  });

  it("security headers are sent", async () => {
    const res = await http("GET", "/login");
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.ok(res.headers.get("permissions-policy"));
    assert.equal(res.headers.get("x-powered-by"), null);
    assert.equal((await http("GET", "/api/leads", { cookie: owner.cookie })).headers.get("cache-control"), "no-store");
  });

  it("logout revokes the session on the server", async () => {
    const user = await register("logout");
    assert.equal((await http("GET", "/api/leads", { cookie: user.cookie })).status, 200);
    const out = await http("POST", "/api/auth/logout", { cookie: user.cookie });
    assert.equal(out.status, 200);
    const reused = await http("GET", "/api/leads", { cookie: user.cookie });
    assert.equal(reused.status, 403, "a copied cookie stops working after logout");
    const page = await http("GET", "/dashboard/leads", { cookie: user.cookie });
    assert.ok([307, 308].includes(page.status));
  });
});
