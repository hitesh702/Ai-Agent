/**
 * Backfill phone-identity suppression for opted-out leads that still exist.
 * Refuses every target that cannot prove it is the disposable launcher's own
 * local mongod. A database name, including a smartcall_test_ prefix, is not
 * enough. Default is dry-run. Pass --apply to write.
 * This file is not a production migration and cannot target production.
 *
 * The disposable launcher must supply SMARTCALL_RUN, SMARTCALL_PORT,
 * SMARTCALL_MONGOD_PID, SMARTCALL_DBPATH, SMARTCALL_WORKER_ID,
 * MONGODB_URI, and TEST_MONGODB_URI. Both URIs must be the exact owned URI.
 */
import mongoose from "mongoose";
import { validateServer, verifyProcess } from "@/lib/testing/isolated-mongo";
import { disposableBackfillOwner, backfillPhoneSuppressions } from "@/lib/privacy/phone-suppression-backfill";

let owner;
try {
  owner = disposableBackfillOwner(process.env);
} catch {
  console.error("Refusing to backfill. Disposable server ownership was not proven.");
  process.exit(1);
}

const uri = process.env.MONGODB_URI ?? "";
const client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
try {
  await client.connect();
  const identity = await verifyProcess(client, owner);
  const hello = await client.db("admin").command({ hello: 1 });
  validateServer(owner, identity.pid, identity.path, hello);
} catch {
  console.error("Refusing to backfill. The running server does not match the owned disposable instance.");
  process.exit(1);
} finally {
  await client.close().catch(() => undefined);
}

const apply = process.argv.includes("--apply");
const result = await backfillPhoneSuppressions({ dryRun: !apply });
console.log(JSON.stringify({ ...result, database: owner.run }));
