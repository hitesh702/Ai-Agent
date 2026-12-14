/**
 * Billing integration tests against an isolated MongoDB.
 *
 * Required: TEST_MONGODB_URI pointing at a database whose name is not callai.
 * This file is not part of `npm test`. Example:
 * TEST_MONGODB_URI="mongodb://127.0.0.1:27991/callai_stage2_test" \
 *   npx tsx --test tests/isolated/stage2-billing.test.ts
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { assertIsolatedTestDatabase } from "../../lib/testing/isolated-mongo";

const { name: expectedDatabase } = assertIsolatedTestDatabase();

type TelephonyProvider = import("../../lib/telephony/types").TelephonyProvider;
type Loaded = {
  prisma: typeof import("../../lib/db").prisma;
  connectMongoDB: typeof import("../../lib/mongodb").connectMongoDB;
  CallStatus: typeof import("@prisma/client").CallStatus;
  SubscriptionStatus: typeof import("@prisma/client").SubscriptionStatus;
  ApiError: typeof import("../../lib/api/http").ApiError;
  startOutboundCallForBusiness: typeof import("../../lib/calls/start-call").startOutboundCallForBusiness;
  getCallEvidence: typeof import("../../lib/calling/call-evidence").getCallEvidence;
  recordCallBillingOnce: typeof import("../../lib/billing/call-ledger").recordCallBillingOnce;
  sumLedgerDurationSeconds: typeof import("../../lib/billing/call-ledger").sumLedgerDurationSeconds;
  periodMinutesFromDurations: typeof import("../../lib/billing/minutes").periodMinutesFromDurations;
  minutesRemaining: typeof import("../../lib/billing/usage").minutesRemaining;
  getUsageForBusiness: typeof import("../../lib/billing/usage").getUsageForBusiness;
  applyProviderSnapshot: typeof import("../../lib/telephony/sync").applyProviderSnapshot;
  mongoose: typeof import("mongoose");
};

const runtime = {} as Loaded;

const suffix = `stage2-${Date.now()}`;
const INSIDE_CALLING_HOURS = new Date("2026-12-14T04:30:00.000Z");
const periodStart = new Date(Date.now() - 60 * 60 * 1000);
const periodEnd = new Date(Date.now() + 30 * 86_400_000);

function provider(start: (input: { recordingEnabled?: boolean }) => Promise<{ providerCallId: string }>): TelephonyProvider {
  return {
    name: "fake",
    isConfigured: () => true,
    async startOutboundCall(input) {
      return start(input);
    },
    async fetchCall() {
      throw new Error("not used");
    },
  };
}

async function loadRuntime() {
  const [{ prisma }, mongodb, client, http, startCall, evidence, ledger, minutes, usage, sync, mongoose] = await Promise.all([
    import("../../lib/db"),
    import("../../lib/mongodb"),
    import("@prisma/client"),
    import("../../lib/api/http"),
    import("../../lib/calls/start-call"),
    import("../../lib/calling/call-evidence"),
    import("../../lib/billing/call-ledger"),
    import("../../lib/billing/minutes"),
    import("../../lib/billing/usage"),
    import("../../lib/telephony/sync"),
    import("mongoose"),
  ]);
  runtime.prisma = prisma;
  runtime.connectMongoDB = mongodb.connectMongoDB;
  runtime.CallStatus = client.CallStatus;
  runtime.SubscriptionStatus = client.SubscriptionStatus;
  runtime.ApiError = http.ApiError;
  runtime.startOutboundCallForBusiness = startCall.startOutboundCallForBusiness;
  runtime.getCallEvidence = evidence.getCallEvidence;
  runtime.recordCallBillingOnce = ledger.recordCallBillingOnce;
  runtime.sumLedgerDurationSeconds = ledger.sumLedgerDurationSeconds;
  runtime.periodMinutesFromDurations = minutes.periodMinutesFromDurations;
  runtime.minutesRemaining = usage.minutesRemaining;
  runtime.getUsageForBusiness = usage.getUsageForBusiness;
  runtime.applyProviderSnapshot = sync.applyProviderSnapshot;
  runtime.mongoose = mongoose.default;
}

async function paidBusiness(name: string) {
  const owner = await runtime.prisma.user.create({
    data: { name, email: `${name}-${suffix}@example.com`, passwordHash: "x" },
  });
  const business = await runtime.prisma.business.create({
    data: { ownerId: owner.id, name: `${name} ${suffix}`, timezone: "Asia/Kolkata" },
  });
  await runtime.prisma.subscription.create({
    data: {
      businessId: business.id,
      plan: "STARTER",
      status: runtime.SubscriptionStatus.ACTIVE,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    },
  });
  return business.id;
}

async function agentAndLead(businessId: string, phone: string) {
  const agent = await runtime.prisma.agent.create({ data: { businessId, name: "Agent", active: true } });
  const lead = await runtime.prisma.lead.create({
    data: {
      businessId,
      name: "Caller",
      phone,
      consentStatus: "GRANTED",
      consentAt: new Date("2026-01-01T00:00:00.000Z"),
      consentVersion: "v1",
    },
  });
  return { agentId: agent.id, leadId: lead.id };
}

async function connectedName() {
  const connection = await runtime.connectMongoDB();
  const connected = connection.connection.name ?? "";
  if (connected.toLowerCase() === "callai" || connected !== expectedDatabase) {
    throw new Error(`Connected to "${connected}". Expected isolated database "${expectedDatabase}". Aborting before writes.`);
  }
  return connected;
}

describe("isolated stage 2 billing", () => {
  before(loadRuntime);

  after(async () => {
    if (!runtime.mongoose || runtime.mongoose.connection.readyState !== 1) return;
    const connected = runtime.mongoose.connection.name ?? "";
    if (connected.toLowerCase() === "callai" || connected !== expectedDatabase) {
      await runtime.mongoose.disconnect();
      return;
    }
    await runtime.mongoose.connection.dropDatabase();
    await runtime.prisma.$disconnect();
  });

  it("bills two short calls once, ignores a repeated webhook, and keeps one ledger row", async () => {
    await connectedName();
    const businessId = await paidBusiness("short");
    const firstSeat = await agentAndLead(businessId, "9011100001");
    const secondSeat = await agentAndLead(businessId, "9011100002");
    const recordingFlags: boolean[] = [];
    const dial = provider(async (input) => {
      recordingFlags.push(input.recordingEnabled === true);
      return { providerCallId: `short-${recordingFlags.length}-${suffix}` };
    });
    const first = await runtime.startOutboundCallForBusiness(
      { businessId, ...firstSeat },
      { now: INSIDE_CALLING_HOURS, provider: dial },
    );
    const second = await runtime.startOutboundCallForBusiness(
      { businessId, ...secondSeat },
      { now: INSIDE_CALLING_HOURS, provider: dial },
    );
    assert.deepEqual(recordingFlags, [false, false]);
    assert.equal((await runtime.getCallEvidence(first.id))?.recordingAuthorized, false);

    const finalSnapshot = (providerCallId: string, seconds: number) => ({
      providerCallId,
      status: "ended",
      durationSeconds: seconds,
      billingFinal: true,
      raw: {},
    });
    await runtime.applyProviderSnapshot({
      callaiCallId: first.id,
      snapshot: finalSnapshot(`short-1-${suffix}`, 30),
    });
    await runtime.applyProviderSnapshot({
      callaiCallId: first.id,
      snapshot: finalSnapshot(`short-1-${suffix}`, 90),
    });
    await runtime.applyProviderSnapshot({
      callaiCallId: second.id,
      snapshot: finalSnapshot(`short-2-${suffix}`, 30),
    });

    const storedFirst = await runtime.prisma.call.findUnique({ where: { id: first.id } });
    const storedSecond = await runtime.prisma.call.findUnique({ where: { id: second.id } });
    assert.equal(storedFirst?.duration, 30);
    assert.equal(storedSecond?.duration, 30);

    const ledgerCount = await runtime.mongoose.connection.collection("call_billing_events").countDocuments({
      callId: { $in: [first.id, second.id] },
    });
    assert.equal(ledgerCount, 2);
    const duplicate = await runtime.recordCallBillingOnce({
      businessId,
      callId: first.id,
      providerCallId: `short-1-${suffix}`,
      durationSeconds: 90,
      status: runtime.CallStatus.ENDED,
      endedReason: null,
      startedAt: null,
      endedAt: new Date(),
    });
    assert.equal(duplicate, "duplicate");
    assert.equal(
      await runtime.mongoose.connection.collection("call_billing_events").countDocuments({ callId: first.id }),
      1,
    );

    const usage = await runtime.getUsageForBusiness(businessId);
    const ledgerSeconds = await runtime.sumLedgerDurationSeconds(businessId, usage.periodStart);
    const billedMinutes = runtime.periodMinutesFromDurations([storedFirst?.duration, storedSecond?.duration]);
    assert.equal(ledgerSeconds, 60);
    assert.equal(billedMinutes, 1);
    assert.equal(usage.minutesUsed, billedMinutes);
    assert.equal(usage.includedMinutes, 500);
    assert.equal(runtime.minutesRemaining(usage), true);
  });

  it("lets only one call start when one minute remains", async () => {
    await connectedName();
    const businessId = await paidBusiness("race");
    const first = await agentAndLead(businessId, "9011100010");
    const second = await agentAndLead(businessId, "9011100011");
    await runtime.prisma.call.create({
      data: {
        businessId,
        agentId: first.agentId,
        leadId: first.leadId,
        status: runtime.CallStatus.ENDED,
        duration: 499 * 60,
        createdAt: new Date(),
      },
    });
    let started = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dial = provider(async () => {
      started += 1;
      await gate;
      return { providerCallId: `race-${started}-${suffix}` };
    });
    const results = Promise.allSettled([
      runtime.startOutboundCallForBusiness({ businessId, ...first }, { now: INSIDE_CALLING_HOURS, provider: dial }),
      runtime.startOutboundCallForBusiness(
        { businessId, agentId: first.agentId, leadId: second.leadId },
        { now: INSIDE_CALLING_HOURS, provider: dial },
      ),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    release();
    const settled = await results;
    assert.equal(settled.filter((result) => result.status === "fulfilled").length, 1);
    const denied = settled.find((result) => result.status === "rejected") as PromiseRejectedResult;
    assert.equal(denied.reason instanceof runtime.ApiError && denied.reason.status, 402);
    assert.equal(started, 1);
    const usage = await runtime.getUsageForBusiness(businessId);
    assert.equal(usage.minutesUsed, runtime.periodMinutesFromDurations([499 * 60]));
    assert.equal(usage.minutesUsed, 499);
  });
});
