import mongoose, { Schema, type ClientSession } from "mongoose";
import { ApiError } from "@/lib/api/http";
import { prisma, type DatabaseClient } from "@/lib/db";
import { MongoPrisma } from "@/lib/mongo-prisma";
import { createId } from "@/lib/models/ids";
import { connectMongoDB } from "@/lib/mongodb";
import { getUsageForBusiness } from "@/lib/billing/usage";

function databaseFor(session?: ClientSession | null): DatabaseClient {
  return session ? (new MongoPrisma(session) as unknown as DatabaseClient) : prisma;
}

const LEAD_HOLD_MS = 2 * 60 * 1000;
const CALL_HOLD_MS = 2 * 60 * 60 * 1000;

type HoldEntry = {
  id: string;
  amount: number;
  callId: string | null;
  expiresAt: Date;
};

const usageHoldSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    businessId: { type: String, required: true },
    kind: { type: String, required: true },
    held: { type: Number, required: true, default: 0 },
    committed: { type: Number, required: true, default: 0 },
    holds: {
      type: [
        {
          id: { type: String, required: true },
          amount: { type: Number, required: true },
          callId: { type: String, default: null },
          expiresAt: { type: Date, required: true },
        },
      ],
      default: [],
    },
  },
  { collection: "usage_holds", timestamps: true },
);
usageHoldSchema.index({ businessId: 1, kind: 1 });
usageHoldSchema.index({ "holds.callId": 1 });
usageHoldSchema.index({ "holds.expiresAt": 1 });

const UsageHoldModel =
  mongoose.models.UsageHold || mongoose.model("UsageHold", usageHoldSchema);

let indexesReady: Promise<void> | null = null;

export function ensureUsageHoldIndexes() {
  if (!indexesReady) {
    indexesReady = connectMongoDB().then(() => UsageHoldModel.createIndexes());
  }
  return indexesReady;
}

function isDuplicate(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 11000;
}

function claimPipeline(input: {
  key: string;
  businessId: string;
  kind: string;
  holdId: string;
  amount: number;
  observed: number;
  limit: number;
  callId: string | null;
  expiresAt: Date;
  now: Date;
}) {
  return [
    {
      $set: {
        key: input.key,
        businessId: input.businessId,
        kind: input.kind,
        committed: { $max: [{ $ifNull: ["$committed", 0] }, input.observed] },
        holds: {
          $filter: {
            input: { $ifNull: ["$holds", []] },
            as: "hold",
            cond: { $gt: ["$$hold.expiresAt", input.now] },
          },
        },
      },
    },
    { $set: { held: { $sum: "$holds.amount" } } },
    {
      $set: {
        holds: {
          $cond: [
            { $lte: [{ $add: ["$committed", "$held", input.amount] }, input.limit] },
            {
              $concatArrays: [
                "$holds",
                [{
                  id: input.holdId,
                  amount: input.amount,
                  callId: input.callId,
                  expiresAt: input.expiresAt,
                }],
              ],
            },
            "$holds",
          ],
        },
      },
    },
    { $set: { held: { $sum: "$holds.amount" } } },
  ];
}

async function claim(input: {
  businessId: string;
  kind: "leads" | "minutes" | "agents";
  periodStart: Date;
  amount: number;
  observed: number;
  limit: number;
  callId?: string | null;
  ttlMs: number;
  session?: ClientSession | null;
}) {
  // Index builds take a collection lock. Doing that inside an open transaction
  // deadlocks the attempt until the server aborts it and the driver retries.
  if (!input.session?.inTransaction()) await ensureUsageHoldIndexes();
  const holdId = createId();
  const now = new Date();
  const key = `${input.kind}:${input.businessId}:${input.periodStart.toISOString()}`;
  const pipeline = claimPipeline({
    key,
    businessId: input.businessId,
    kind: input.kind,
    holdId,
    amount: input.amount,
    observed: input.observed,
    limit: input.limit,
    callId: input.callId ?? null,
    expiresAt: new Date(now.getTime() + input.ttlMs),
    now,
  });
  const options = { returnDocument: "after" as const, updatePipeline: true, session: input.session ?? undefined };
  let saved: { holds?: HoldEntry[] } | null = null;
  try {
    saved = await UsageHoldModel.findOneAndUpdate({ key }, pipeline, { ...options, upsert: true });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    saved = await UsageHoldModel.findOneAndUpdate({ key }, pipeline, options);
  }
  const accepted = saved?.holds?.some((hold) => hold.id === holdId) ?? false;
  return { holdId, key, accepted };
}

async function dropHold(key: string, holdId: string, commit: boolean) {
  const now = new Date();
  await UsageHoldModel.findOneAndUpdate({ key }, [
    {
      $set: {
        committed: {
          $add: [
            { $ifNull: ["$committed", 0] },
            commit
              ? {
                  $sum: {
                    $map: {
                      input: { $ifNull: ["$holds", []] },
                      as: "hold",
                      in: { $cond: [{ $eq: ["$$hold.id", holdId] }, "$$hold.amount", 0] },
                    },
                  },
                }
              : 0,
          ],
        },
        holds: {
          $filter: {
            input: { $ifNull: ["$holds", []] },
            as: "hold",
            cond: {
              $and: [
                { $ne: ["$$hold.id", holdId] },
                { $gt: ["$$hold.expiresAt", now] },
              ],
            },
          },
        },
      },
    },
    { $set: { held: { $sum: "$holds.amount" } } },
  ], { updatePipeline: true });
}

export type CapacityHold = {
  /** `commit` counts the reserved amount as used. A second call does nothing. */
  release: (commit?: boolean) => Promise<void>;
};

/**
 * Reserve lead slots for this business and billing period.
 * Call `release` after the insert commits, or if the insert fails.
 * Releasing twice does not free the slots a second time.
 * A null lead limit (Business plan) does not reserve.
 */
export async function reserveLeadSlots(
  businessId: string,
  adding: number,
  session?: ClientSession | null,
): Promise<CapacityHold> {
  if (!Number.isInteger(adding) || adding < 1) {
    throw new ApiError(400, "Number of new leads must be a whole number of 1 or more");
  }
  const usage = await getUsageForBusiness(businessId, new Date(), databaseFor(session));
  if (!usage.hasActiveSubscription) {
    throw new ApiError(402, "Subscribe to a plan before adding leads.");
  }
  if (usage.includedLeads === null) return { release: async () => {} };

  const claimed = await claim({
    businessId,
    kind: "leads",
    periodStart: usage.periodStart,
    amount: adding,
    observed: usage.leadsUsed,
    limit: usage.includedLeads,
    ttlMs: LEAD_HOLD_MS,
    session,
  });
  if (!claimed.accepted) {
    throw new ApiError(402, "This plan has no leads left for this period.");
  }
  let released = false;
  return {
    release: async (commit = false) => {
      if (released) return;
      released = true;
      await dropHold(claimed.key, claimed.holdId, commit);
    },
  };
}

/**
 * Reserve lead slots, run the insert, then release the reservation.
 * The inserted rows are what the next check counts.
 */
export async function withLeadCapacity<T>(
  businessId: string,
  adding: number,
  write: () => Promise<T>,
): Promise<T> {
  const hold = await reserveLeadSlots(businessId, adding);
  try {
    const result = await write();
    await hold.release(true);
    return result;
  } catch (error) {
    await hold.release(false);
    throw error;
  }
}

const AGENT_EPOCH = new Date(0);

/**
 * Reserve one AI agent slot for this business. The cap is the number of agents
 * kept, not a monthly allowance. Existing agents are never deleted when the
 * count is already over the plan limit.
 */
export async function reserveAgentSlot(businessId: string): Promise<CapacityHold> {
  const usage = await getUsageForBusiness(businessId);
  if (!usage.hasActiveSubscription) {
    throw new ApiError(402, "Subscribe to a plan before creating an AI agent.");
  }
  if (usage.includedAgents === null) return { release: async () => {} };
  const claimed = await claim({
    businessId,
    kind: "agents",
    periodStart: AGENT_EPOCH,
    amount: 1,
    observed: usage.agentsUsed,
    limit: usage.includedAgents,
    ttlMs: LEAD_HOLD_MS,
  });
  if (!claimed.accepted) {
    throw new ApiError(402, "This plan has no AI agent slots left.");
  }
  let released = false;
  return {
    release: async (commit = false) => {
      if (released) return;
      released = true;
      await dropHold(claimed.key, claimed.holdId, commit);
    },
  };
}

/**
 * Hold one minute before the provider is asked to dial.
 * The hold expires on its own if no final webhook arrives.
 */
export async function reserveCallMinute(
  businessId: string,
  callId: string,
  ttlMs = CALL_HOLD_MS,
): Promise<CapacityHold> {
  const usage = await getUsageForBusiness(businessId);
  if (!usage.hasActiveSubscription) {
    throw new ApiError(402, "Subscribe to a plan before placing calls.");
  }
  if (usage.includedMinutes === null) {
    return { release: async () => {} };
  }
  const claimed = await claim({
    businessId,
    kind: "minutes",
    periodStart: usage.periodStart,
    amount: 1,
    observed: usage.minutesUsed,
    limit: usage.includedMinutes,
    callId,
    ttlMs,
  });
  if (!claimed.accepted) {
    throw new ApiError(402, "This plan has no calling minutes left for this period.");
  }
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      await dropHold(claimed.key, claimed.holdId, false);
    },
  };
}

/** Minutes or leads currently held for this business. Expired holds are ignored. */
export async function activeHoldAmount(businessId: string, kind: "leads" | "minutes") {
  await ensureUsageHoldIndexes();
  const now = new Date();
  const docs = await UsageHoldModel.find({ businessId, kind }).lean();
  let total = 0;
  for (const doc of docs) {
    for (const hold of (doc.holds ?? []) as HoldEntry[]) {
      if (new Date(hold.expiresAt).getTime() > now.getTime()) total += hold.amount;
    }
  }
  return total;
}

/**
 * Drop this call's minute hold and remember the minutes already stored on the call.
 * A repeated webhook finds no hold and does not add the duration again.
 */
export async function settleCallMinute(businessId: string, callId: string) {
  await ensureUsageHoldIndexes();
  const usage = await getUsageForBusiness(businessId);
  if (usage.includedMinutes === null) return;
  const now = new Date();
  const key = `minutes:${businessId}:${usage.periodStart.toISOString()}`;
  await UsageHoldModel.updateOne(
    { key },
    [
      {
        $set: {
          committed: { $max: [{ $ifNull: ["$committed", 0] }, usage.minutesUsed] },
          holds: {
            $filter: {
              input: { $ifNull: ["$holds", []] },
              as: "hold",
              cond: {
                $and: [
                  { $ne: ["$$hold.callId", callId] },
                  { $gt: ["$$hold.expiresAt", now] },
                ],
              },
            },
          },
        },
      },
      { $set: { held: { $sum: "$holds.amount" } } },
    ],
    { updatePipeline: true },
  );
}
