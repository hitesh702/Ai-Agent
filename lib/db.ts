import type { PrismaClient } from "@prisma/client";
import type { ClientSession } from "mongoose";
import { MongoPrisma } from "@/lib/mongo-prisma";

const globalForDb = globalThis as { mongoPrisma?: MongoPrisma };

function getClient() {
  if (!globalForDb.mongoPrisma) {
    globalForDb.mongoPrisma = new MongoPrisma(null);
  }
  return globalForDb.mongoPrisma;
}

/**
 * Public database client. Transactions accept only an interactive callback,
 * so an array of eager query promises is rejected by the type checker and at runtime.
 */
export type OptOutRequestRow = {
  id: string;
  businessId: string;
  leadId: string;
  source: string;
  actorUserId: string | null;
  status: "PENDING" | "APPLIED";
  requestedAt: Date;
  appliedAt: Date | null;
  auditEventId: string | null;
  attempts: number;
  lastErrorAt: Date | null;
};

export type RecordingDeletionRow = {
  id: string;
  businessId: string;
  callId: string;
  providerCallId: string | null;
  actorUserId: string | null;
  status: "REQUESTED" | "ACCEPTED" | "UNCERTAIN" | "FAILED" | "COMPLETED";
  attempts: number;
  nextAttemptAt: Date;
  lockedUntil: Date | null;
  lastError: string | null;
  requestedAt: Date;
  acceptedAt: Date | null;
  completedAt: Date | null;
};

type RecordingDeletionDelegate = {
  findFirst(args: { where: Record<string, unknown>; select?: Record<string, boolean> }): Promise<RecordingDeletionRow | null>;
  findMany(args: { where: Record<string, unknown>; select?: Record<string, boolean>; orderBy?: Record<string, string>; take?: number }): Promise<RecordingDeletionRow[]>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
  create(args: { data: Record<string, unknown> }): Promise<RecordingDeletionRow>;
  update(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<RecordingDeletionRow>;
  updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
};

type PhoneSuppressionDelegate = {
  findFirst(args: { where: Record<string, unknown>; select?: Record<string, boolean> }): Promise<{ id: string; keyVersion?: number; phoneHmac?: string } | null>;
  findMany(args: { where: Record<string, unknown>; select?: Record<string, boolean>; take?: number }): Promise<Array<{ id: string; phoneHmac?: string; keyVersion?: number; businessId?: string }>>;
  create(args: { data: Record<string, unknown> }): Promise<{ id: string }>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
};

type OptOutRequestDelegate = {
  findFirst(args: { where: Record<string, unknown>; select?: Record<string, boolean>; orderBy?: Record<string, string> }): Promise<OptOutRequestRow | null>;
  findFirstOrThrow(args: { where: Record<string, unknown> }): Promise<OptOutRequestRow>;
  findMany(args: { where: Record<string, unknown>; select?: Record<string, boolean>; orderBy?: Record<string, string>; take?: number }): Promise<OptOutRequestRow[]>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
  create(args: { data: Record<string, unknown> }): Promise<OptOutRequestRow>;
  update(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<OptOutRequestRow>;
  updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
};

export type TransactionClient = Omit<PrismaClient, "$transaction"> & {
  readonly dbSession: ClientSession | null;
  readonly optOutRequest: OptOutRequestDelegate;
  readonly phoneSuppression: PhoneSuppressionDelegate;
  readonly recordingDeletion: RecordingDeletionDelegate;
  $transaction<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T>;
};

export type DatabaseClient = TransactionClient;

/** Runtime database client. Queries go to MongoDB through the shared Mongoose connection. */
export type MongoDbClient = DatabaseClient;

export const prisma = getClient() as unknown as DatabaseClient;

/** Runs a MongoDB transaction with the runtime client, including its session handle. */
export function runInTransaction<T>(fn: (tx: MongoPrisma) => Promise<T>): Promise<T> {
  return getClient().$transaction(fn);
}
