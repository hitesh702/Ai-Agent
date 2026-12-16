import { prisma } from "@/lib/db";

/**
 * Compile-time contract for the public database client.
 * These functions are not called. `tsc` fails if array-form transactions become legal,
 * because the @ts-expect-error directive would be unused.
 */
export function arrayFormTransactionIsRejected() {
  const queries = [prisma.user.findFirst()];
  // @ts-expect-error Array-form transactions are not part of the database contract
  return prisma.$transaction(queries);
}

export function callbackTransactionIsAccepted() {
  return prisma.$transaction(async (tx) => tx.dbSession);
}
