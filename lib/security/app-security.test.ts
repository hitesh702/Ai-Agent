/**
 * Phase 23 security unit tests (no running server needed).
 * HTTP-level checks (rate limits over the wire, headers, XSS in pages, secrets
 * in responses) live in tests/security/app-security.test.ts.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SignJWT } from "jose";
import { LeadStatus } from "@prisma/client";

process.env.AUTH_SECRET ||= "test-secret-for-app-security-tests";

import { hashPassword, passwordSchema, verifyPassword } from "@/lib/auth/password";
import { createSessionToken, verifySessionToken } from "@/lib/auth/session";
import { findTenantForSession } from "@/lib/auth/tenant";
import { idSchema, leadCreateSchema, leadUpdateSchema, registerBodySchema } from "@/lib/api/schemas";
import { parseId } from "@/lib/api/http";
import { withPrivateRecording } from "@/lib/calls/recording";
import { prisma } from "@/lib/db";
import { describeError, redact } from "@/lib/security/log";
import { consumeRateLimit, isRateLimited } from "@/lib/security/rate-limit";
import { getClientIp, isCrossSiteWrite } from "@/lib/security/request";
import { CallHistory } from "@/component/leads/CallHistory";

const ROOT = process.cwd();
const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) sourceFiles(rel, out);
    else if (/\.(ts|tsx|js|jsx)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(rel);
  }
  return out;
}
const SOURCES = [...sourceFiles("app"), ...sourceFiles("lib"), ...sourceFiles("component"), "proxy.ts"];
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

after(async () => {
  await prisma.rateLimit.deleteMany({ where: { key: { contains: run } } });
  await prisma.user.deleteMany({ where: { email: `sec-${run}@example.com` } });
  await prisma.$disconnect();
});

describe("passwords", () => {
  it("are stored as bcrypt hashes and verified against the hash", async () => {
    const hash = await hashPassword("correct horse battery");
    assert.match(hash, /^\$2[aby]\$12\$/, "bcrypt with cost 12");
    assert.ok(!hash.includes("correct horse"));
    assert.equal(await verifyPassword("correct horse battery", hash), true);
    assert.equal(await verifyPassword("wrong password", hash), false);
  });

  it("must be 8+ characters and fit in bcrypt's 72 bytes", () => {
    assert.equal(passwordSchema.safeParse("short").success, false);
    assert.equal(passwordSchema.safeParse("long enough").success, true);
    assert.equal(passwordSchema.safeParse("a".repeat(73)).success, false);
    assert.equal(passwordSchema.safeParse("é".repeat(40)).success, false, "80 bytes");
  });
});

describe("session tokens", () => {
  it("contain only IDs and verify with the right secret", async () => {
    const token = await createSessionToken({ userId: "u1", businessId: "b1", sessionVersion: 2 });
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    assert.deepEqual(Object.keys(payload).sort(), ["businessId", "exp", "iat", "sv", "userId"]);
    assert.deepEqual(await verifySessionToken(token), { userId: "u1", businessId: "b1", sessionVersion: 2 });
  });

  it("reject tampered, unsigned, expired and wrong-secret tokens", async () => {
    const token = await createSessionToken({ userId: "u1", businessId: "b1" });
    const [header, , signature] = token.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ userId: "u1", businessId: "OTHER", exp: 9999999999 })).toString("base64url");
    assert.equal(await verifySessionToken(`${header}.${forgedPayload}.${signature}`), null, "tampered");

    const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    assert.equal(await verifySessionToken(`${none}.${forgedPayload}.`), null, "alg none");

    const secret = new TextEncoder().encode(process.env.AUTH_SECRET);
    const expired = await new SignJWT({ userId: "u1", businessId: "b1" })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(secret);
    assert.equal(await verifySessionToken(expired), null, "expired");

    const noExpiry = await new SignJWT({ userId: "u1", businessId: "b1" }).setProtectedHeader({ alg: "HS256" }).sign(secret);
    assert.equal(await verifySessionToken(noExpiry), null, "no exp claim");

    const wrong = await new SignJWT({ userId: "u1", businessId: "b1" })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("some-other-secret-value-123456"));
    assert.equal(await verifySessionToken(wrong), null, "wrong secret");
  });

  it("stop working after logout bumps the user's session version", async () => {
    const user = await prisma.user.create({
      data: {
        name: "Sec",
        email: `sec-${run}@example.com`,
        passwordHash: "x",
        businesses: { create: { name: "Sec Biz" } },
      },
      include: { businesses: true },
    });
    const session = { userId: user.id, businessId: user.businesses[0].id, sessionVersion: 0 };
    assert.ok(await findTenantForSession(session));

    await prisma.user.update({ where: { id: user.id }, data: { sessionVersion: { increment: 1 } } });
    assert.equal(await findTenantForSession(session), null, "old session revoked");
    assert.ok(await findTenantForSession({ ...session, sessionVersion: 1 }));
  });
});

describe("rate limiting", () => {
  it("allows up to the limit, then blocks until the window resets", async () => {
    const rule = { name: `test-${run}`, limit: 3, windowMs: 60_000 };
    const start = new Date();
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await consumeRateLimit(rule, "1.2.3.4", start));
    assert.deepEqual(results.map((r) => r.allowed), [true, true, true, false]);
    assert.ok(results[3].retryAfterSeconds > 0 && results[3].retryAfterSeconds <= 60);
    assert.equal(await isRateLimited(rule, "1.2.3.4", start), true);
    assert.equal(await isRateLimited(rule, "5.6.7.8", start), false, "other clients are not affected");

    const later = new Date(start.getTime() + 61_000);
    assert.equal((await consumeRateLimit(rule, "1.2.3.4", later)).allowed, true, "window reset");
  });
});

describe("CSRF and client IP", () => {
  const req = (method: string, headers: Record<string, string>) =>
    new Request("http://localhost:3000/api/leads", { method, headers });

  it("blocks cross-site writes and allows same-origin and server-to-server calls", () => {
    assert.equal(isCrossSiteWrite(req("POST", { host: "localhost:3000", origin: "https://evil.example" })), true);
    assert.equal(isCrossSiteWrite(req("DELETE", { host: "localhost:3000", "sec-fetch-site": "cross-site" })), true);
    assert.equal(isCrossSiteWrite(req("POST", { host: "localhost:3000", origin: "null" })), true);
    assert.equal(isCrossSiteWrite(req("POST", { host: "localhost:3000", origin: "http://localhost:3000" })), false);
    assert.equal(isCrossSiteWrite(req("POST", { host: "localhost:3000" })), false, "no Origin: webhook/cron caller");
    assert.equal(isCrossSiteWrite(req("GET", { host: "localhost:3000", origin: "https://evil.example" })), false);
  });

  it("reads the first forwarded IP, or none", () => {
    assert.equal(getClientIp(new Headers({ "x-forwarded-for": "203.0.113.5, 10.0.0.1" })), "203.0.113.5");
    assert.equal(getClientIp(new Headers()), null);
  });
});

describe("input validation", () => {
  it("rejects invalid IDs", () => {
    for (const bad of ["", "../etc/passwd", "a b", "x'; DROP TABLE Lead;--", "a".repeat(65)]) {
      assert.equal(idSchema.safeParse(bad).success, false, bad);
      assert.throws(() => parseId(bad), /Invalid id/);
    }
    assert.equal(parseId("cmg1abcde0000xyz12345678"), "cmg1abcde0000xyz12345678");
  });

  it("rejects invalid enums, phones, dates and oversized text", () => {
    assert.equal(leadUpdateSchema.safeParse({ status: "HACKED" }).success, false);
    assert.equal(leadUpdateSchema.safeParse({ status: LeadStatus.INTERESTED }).success, true);
    assert.equal(leadCreateSchema.safeParse({ name: "Asha", phone: "<script>12345</script>" }).success, false);
    assert.equal(leadCreateSchema.safeParse({ name: "Asha", phone: "+91 98765 43210" }).success, true);
    assert.equal(leadUpdateSchema.safeParse({ followUpAt: "not-a-date" }).success, false);
    assert.equal(leadUpdateSchema.safeParse({ notes: "x".repeat(5001) }).success, false);
    assert.equal(registerBodySchema.safeParse({ name: "A", email: "bad", password: "1", businessName: "B" }).success, false);
  });
});

describe("logging", () => {
  it("redacts sensitive fields and hides Prisma query data", () => {
    const out = redact({ userId: "u1", password: "p", phone: "+91", transcript: "t", token: "x", apiKey: "k", ip: "1.1.1.1" });
    assert.deepEqual(out, {
      userId: "u1",
      password: "[redacted]",
      phone: "[redacted]",
      transcript: "[redacted]",
      token: "[redacted]",
      apiKey: "[redacted]",
      ip: "1.1.1.1",
    });
    const prismaError = Object.assign(new Error("Invalid invocation: data { phone: '+919876543210' }"), {
      name: "PrismaClientValidationError",
    });
    assert.equal(describeError(prismaError), "PrismaClientValidationError");
  });
});

describe("call data", () => {
  it("never hands the provider recording URL to the browser", () => {
    const call = withPrivateRecording({ id: "call1", recordingUrl: "https://storage.vapi.ai/secret.wav" });
    assert.equal(call.recordingUrl, "/api/calls/call1/recording");
    assert.equal(withPrivateRecording({ id: "call2", recordingUrl: null }).recordingUrl, null);
  });

  it("renders user-generated text escaped (XSS)", () => {
    const payload = `<script>alert("xss")</script><img src=x onerror=alert(1)>`;
    const html = renderToStaticMarkup(
      createElement(CallHistory, {
        items: [
          {
            id: "c1",
            date: "1 Jan",
            time: "10:00",
            dateIso: "2026-01-01",
            status: "Completed",
            duration: "1m",
            callType: "Outbound AI",
            agent: payload,
            notes: payload,
            recordingUrl: "/api/calls/c1/recording",
          },
        ],
      }),
    );
    assert.ok(!html.includes("<script>"), "no raw script tag");
    assert.ok(!html.includes("<img"), "no injected element");
    assert.ok(html.includes("&lt;script&gt;"), "shown as text");
  });
});

describe("static security checks", () => {
  it("has no unsafe raw SQL or string-built queries", () => {
    for (const file of SOURCES) {
      const code = read(file);
      assert.doesNotMatch(code, /\$(queryRawUnsafe|executeRawUnsafe)\b/, file);
      assert.doesNotMatch(code, /\$(queryRaw|executeRaw)\s*\(/, `${file}: use tagged templates`);
      assert.doesNotMatch(code, /["'`]\s*(SELECT|INSERT|UPDATE|DELETE)\s[^"'`]*["'`]\s*\+/i, file);
    }
  });

  it("has no raw HTML rendering", () => {
    for (const file of SOURCES) {
      assert.doesNotMatch(read(file), /dangerouslySetInnerHTML|\.innerHTML\s*=/, file);
    }
  });

  it("keeps secrets out of browser code", () => {
    for (const file of SOURCES) {
      const code = read(file);
      assert.doesNotMatch(code, /NEXT_PUBLIC_[A-Z_]*(SECRET|KEY|TOKEN|PASSWORD|DATABASE)/, file);
      if (/^\s*["']use client["']/.test(code)) {
        const envs = [...code.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]);
        assert.deepEqual(envs.filter((name) => name !== "NODE_ENV" && !name.startsWith("NEXT_PUBLIC_")), [], file);
        assert.doesNotMatch(code, /from ["']@\/lib\/db["']/, `${file} imports the database client`);
      }
    }
  });

  it("does not commit secret files or real secret values", () => {
    const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n");
    for (const name of [".env", ".env.local", ".env.production", ".env.production.local", "prisma/dev.db"]) {
      assert.ok(!tracked.includes(name), `${name} must not be tracked`);
    }
    const gitignore = read(".gitignore");
    assert.match(gitignore, /^\.env$/m);
    assert.match(gitignore, /^\.env\.local$/m);
    assert.match(gitignore, /^\.env\.production\.local$/m);

    for (const line of read(".env.example").split("\n")) {
      const match = line.match(/^([A-Z0-9_]*(SECRET|KEY|TOKEN|PASSWORD)[A-Z0-9_]*)=(.*)$/);
      if (!match) continue;
      const value = match[3].replace(/^"|"$/g, "");
      assert.ok(value === "" || /^replace-with/.test(value), `${match[1]} in .env.example must be empty or a placeholder`);
    }
  });
});
