import "dotenv/config";
import { PRODUCTION_DATABASE_NAME } from "./lib/db/database-name";
import { databaseNameFromUri } from "./lib/testing/isolated-mongo";

function assertDisposableDatabase() {
  const uri = process.env.MONGODB_URI?.trim() ?? "";
  if (!uri) {
    throw new Error("MONGODB_URI is missing. Cleanup did not connect.");
  }
  let name = "";
  try {
    name = databaseNameFromUri(uri).toLowerCase();
  } catch {
    throw new Error("MONGODB_URI is not a valid MongoDB URL. Cleanup did not connect.");
  }
  if (!name || name === "callai" || name === PRODUCTION_DATABASE_NAME) {
    throw new Error("Cleanup refuses callai and smartcall_production. It did not connect.");
  }
}

async function main() {
  assertDisposableDatabase();
  const { prisma } = await import("./lib/db");
  const users = await prisma.user.findMany({
    where: { email: { startsWith: "e2e-", endsWith: "@example.com" } },
    select: { id: true, email: true },
  });
  const ids = users.map((u) => u.id);
  const biz = await prisma.business.deleteMany({ where: { ownerId: { in: ids } } });
  const del = await prisma.user.deleteMany({ where: { id: { in: ids } } });
  console.log({ users: users.map((u) => u.email), businessesDeleted: biz.count, usersDeleted: del.count });
  await prisma.$disconnect();
}

main();
