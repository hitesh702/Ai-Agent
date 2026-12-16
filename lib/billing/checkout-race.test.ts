import "@/lib/testing/require-launcher";
/**
 * Checkout lock tests. The Razorpay API is fake. The lock is the real database.
 * Run with npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { SubscriptionStatus } from "@prisma/client";
import { prisma } from "../db";
import { ApiError } from "../api/http";
import { checkoutForBusiness, expireCheckoutLock, type CheckoutGateway, type ProviderSubscription } from "./checkout-service";

const suffix = `chk-${Date.now()}`;
const businessIds: string[] = [];

async function business(name: string) {
  const owner = await prisma.user.create({
    data: { name, email: `${name}-${suffix}@example.com`, passwordHash: "x" },
  });
  const row = await prisma.business.create({
    data: { ownerId: owner.id, name: `${name} ${suffix}` },
  });
  businessIds.push(row.id);
  return row.id;
}

function gateway(options: {
  create?: CheckoutGateway["create"];
  fetch?: CheckoutGateway["fetch"];
  findByAttempt?: CheckoutGateway["findByAttempt"];
} = {}): CheckoutGateway & { created: string[] } {
  const created: string[] = [];
  const known = new Map<string, ProviderSubscription & { notes?: Record<string, string> }>();
  return {
    created,
    async create(input) {
      if (options.create) return options.create(input);
      const id = `sub_${created.length}_${suffix}`;
      created.push(id);
      const row = { id, status: "created", customer_id: null, notes: input.notes };
      known.set(id, row);
      return row;
    },
    async fetch(id) {
      if (options.fetch) return options.fetch(id);
      return known.get(id) ?? { id, status: "created", customer_id: null };
    },
    async cancel() {},
    async findByAttempt(businessId, attemptId) {
      if (options.findByAttempt) return options.findByAttempt(businessId, attemptId);
      for (const row of known.values()) {
        if (row.notes?.businessId === businessId && row.notes?.attemptId === attemptId) return row;
      }
      return null;
    },
  };
}

describe("checkout lock", () => {
  let first = "";

  before(async () => {
    // Synthetic IDs for this worker's fake gateway. No account or API keys.
    process.env.RAZORPAY_STARTER_PLAN_ID = "plan_testStarter";
    process.env.RAZORPAY_GROWTH_PLAN_ID = "plan_testGrowth";
    first = await business("one");
  });

  after(async () => {
    await prisma.business.deleteMany({ where: { id: { in: businessIds } } });
    await prisma.user.deleteMany({ where: { email: { contains: suffix } } });
    await prisma.$disconnect();
  });

  it("allows only one of two simultaneous checkouts for the same business", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = () => {
        resolve();
      };
    });
    let calls = 0;
    const pay = gateway({
      create: async (input) => {
        calls += 1;
        await gate;
        return { id: `sub_race_${suffix}`, customer_id: null, status: "created", notes: input.notes } as ProviderSubscription;
      },
    });
    const both = Promise.allSettled([
      checkoutForBusiness({ businessId: first, plan: "STARTER", gateway: pay }),
      checkoutForBusiness({ businessId: first, plan: "STARTER", gateway: pay }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    const results = await both;
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal((rejected[0] as PromiseRejectedResult).reason instanceof ApiError, true);
    assert.equal(((rejected[0] as PromiseRejectedResult).reason as ApiError).status, 409);
    assert.equal(calls, 1);
    const rows = await prisma.subscription.count({ where: { businessId: first } });
    assert.equal(rows, 1);
  });

  it("lets two businesses check out at the same time", async () => {
    const left = await business("left");
    const right = await business("right");
    const pay = gateway();
    const [a, b] = await Promise.all([
      checkoutForBusiness({ businessId: left, plan: "GROWTH", gateway: pay }),
      checkoutForBusiness({ businessId: right, plan: "STARTER", gateway: pay }),
    ]);
    assert.notEqual(a.subscriptionId, b.subscriptionId);
    assert.equal(pay.created.length, 2);
  });

  it("releases the lock when the provider rejects the request", async () => {
    const fresh = await business("reject");
    let calls = 0;
    const pay = gateway({
      create: async () => {
        calls += 1;
        if (calls === 1) {
          const error = new Error("bad plan") as Error & { statusCode: number };
          error.statusCode = 400;
          throw error;
        }
        return { id: `sub_after_reject_${suffix}`, customer_id: null, status: "created" };
      },
    });
    await assert.rejects(
      checkoutForBusiness({ businessId: fresh, plan: "STARTER", gateway: pay }),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    );
    const retry = await checkoutForBusiness({ businessId: fresh, plan: "STARTER", gateway: pay });
    assert.equal(retry.subscriptionId, `sub_after_reject_${suffix}`);
    assert.equal(calls, 2);
  });

  it("reuses the provider subscription when the local write fails", async () => {
    const fresh = await business("dbfail");
    let calls = 0;
    let fail = true;
    const pay = gateway({
      create: async () => {
        calls += 1;
        return { id: `sub_saved_${suffix}`, customer_id: "cus_1", status: "created" };
      },
    });
    await assert.rejects(checkoutForBusiness({
      businessId: fresh,
      plan: "STARTER",
      gateway: pay,
      persist: async () => {
        if (fail) throw new Error("database write failed");
      },
    }));
    fail = false;
    await expireCheckoutLock(fresh);
    const retry = await checkoutForBusiness({
      businessId: fresh,
      plan: "STARTER",
      gateway: pay,
      persist: async (row) => prisma.subscription.create({
        data: {
          businessId: row.businessId,
          plan: row.plan,
          status: SubscriptionStatus.PENDING,
          providerSubscriptionId: row.providerSubscriptionId,
          providerCustomerId: row.providerCustomerId,
          paymentEnvironment: row.paymentEnvironment,
        },
      }),
    });
    assert.equal(calls, 1);
    assert.equal(retry.subscriptionId, `sub_saved_${suffix}`);
    const saved = await prisma.subscription.findFirstOrThrow({ where: { businessId: fresh } });
    assert.equal(saved.status, SubscriptionStatus.PENDING);
  });

  it("does not start a second provider subscription while one is active or pending", async () => {
    const active = await business("active");
    await prisma.subscription.create({
      data: {
        businessId: active,
        plan: "GROWTH",
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 86_400_000),
      },
    });
    const pay = gateway();
    await assert.rejects(
      checkoutForBusiness({ businessId: active, plan: "STARTER", gateway: pay }),
      (error: unknown) => error instanceof ApiError && error.status === 409,
    );
    assert.equal(pay.created.length, 0);
    const still = await prisma.subscription.findFirstOrThrow({ where: { businessId: active } });
    assert.equal(still.status, SubscriptionStatus.ACTIVE);

    const pending = await business("pending");
    await prisma.subscription.create({
      data: {
        businessId: pending,
        plan: "STARTER",
        status: SubscriptionStatus.PENDING,
        providerSubscriptionId: `sub_open_${suffix}`,
      },
    });
    const remote = gateway({
      fetch: async () => ({ id: `sub_open_${suffix}`, status: "active", customer_id: null }),
    });
    await assert.rejects(
      checkoutForBusiness({ businessId: pending, plan: "STARTER", gateway: remote }),
      (error: unknown) => error instanceof ApiError && error.status === 409,
    );
    const unchanged = await prisma.subscription.findFirstOrThrow({ where: { businessId: pending } });
    assert.equal(unchanged.status, SubscriptionStatus.PENDING);
    assert.equal(remote.created.length, 0);
  });

  it("recovers an uncertain provider response without creating a second subscription", async () => {
    const fresh = await business("uncertain");
    let calls = 0;
    let saved: ProviderSubscription & { notes?: Record<string, string> } | null = null;
    const pay = gateway({
      create: async (input) => {
        calls += 1;
        saved = { id: `sub_uncertain_${suffix}`, status: "created", customer_id: null, notes: input.notes };
        throw new Error("socket hang up");
      },
      findByAttempt: async (businessId, attemptId) => {
        if (saved?.notes?.businessId === businessId && saved.notes.attemptId === attemptId) return saved;
        return null;
      },
    });
    await assert.rejects(
      checkoutForBusiness({ businessId: fresh, plan: "STARTER", gateway: pay }),
      (error: unknown) => error instanceof ApiError && error.status === 503,
    );
    await expireCheckoutLock(fresh);
    const retry = await checkoutForBusiness({ businessId: fresh, plan: "STARTER", gateway: pay });
    assert.equal(calls, 1);
    assert.equal(retry.subscriptionId, `sub_uncertain_${suffix}`);
  });

  it("does not cancel a live subscription while this process is in test mode", async () => {
    const fresh = await business("env");
    const row = await prisma.subscription.create({
      data: {
        businessId: fresh,
        plan: "STARTER",
        status: SubscriptionStatus.ACTIVE,
        providerSubscriptionId: `sub_live_${suffix}`,
        paymentEnvironment: "live",
      },
    });
    const pay = gateway();
    await assert.rejects(
      checkoutForBusiness({ businessId: fresh, plan: "STARTER", gateway: pay }),
      (error: unknown) => error instanceof ApiError && error.status === 409,
    );
    const saved = await prisma.subscription.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(saved.status, SubscriptionStatus.ACTIVE);
    assert.equal(saved.paymentEnvironment, "live");
    assert.equal(pay.created.length, 0);
  });
});
