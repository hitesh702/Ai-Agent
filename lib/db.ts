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
export type TransactionClient = Omit<PrismaClient, "$transaction"> & {
  readonly dbSession: ClientSession | null;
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
