import "@/lib/testing/require-launcher";
/**
 * Session revocation and rate-limit counters need the isolated test database.
 * `npm test` does not run this file. `npm run test:integration` does, and
 * connectMongoDB refuses to open a database named callai.
 */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

process.env.AUTH_SECRET ||= "test-secret-for-session-store-tests";

import { findTenantForSession } from "@/lib/auth/tenant";
import { prisma } from "@/lib/db";
import { consumeRateLimit, isRateLimited } from "@/lib/security/rate-limit";

const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

after(async () => {
  await prisma.rateLimit.deleteMany({ where: { key: { contains: run } } });
  await prisma.user.deleteMany({ where: { email: `sec-${run}@example.com` } });
  await prisma.$disconnect();
});

describe("session revocation", () => {
  it("stops accepting a token after logout bumps the session version", async () => {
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
    assert.equal(await findTenantForSession(session), null);
    assert.ok(await findTenantForSession({ ...session, sessionVersion: 1 }));
  });
});

describe("rate limit store", () => {
  it("allows up to the limit, then blocks until the window resets", async () => {
    const rule = { name: `test-${run}`, limit: 3, windowMs: 60_000 };
    const start = new Date();
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await consumeRateLimit(rule, "1.2.3.4", start));
    assert.deepEqual(results.map((result) => result.allowed), [true, true, true, false]);
    assert.ok(results[3].retryAfterSeconds > 0 && results[3].retryAfterSeconds <= 60);
    assert.equal(await isRateLimited(rule, "1.2.3.4", start), true);
    assert.equal(await isRateLimited(rule, "5.6.7.8", start), false);

    const later = new Date(start.getTime() + 61_000);
    assert.equal((await consumeRateLimit(rule, "1.2.3.4", later)).allowed, true);
  });
});
