import type { PrismaClient } from "@prisma/client";
import { MongoPrisma } from "@/lib/mongo-prisma";

const globalForDb = globalThis as { mongoPrisma?: MongoPrisma };

function getClient() {
  if (!globalForDb.mongoPrisma) {
    globalForDb.mongoPrisma = new MongoPrisma(null);
  }
  return globalForDb.mongoPrisma;
}

/** Runtime database client. Queries go to MongoDB through the shared Mongoose connection. */
export type MongoDbClient = PrismaClient;

export const prisma = getClient() as unknown as PrismaClient;

/** Runs a MongoDB transaction with the runtime client, including its session handle. */
export function runInTransaction<T>(fn: (tx: MongoPrisma) => Promise<T>): Promise<T> {
  return getClient().$transaction(fn);
}
