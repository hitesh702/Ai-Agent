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
