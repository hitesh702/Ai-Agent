/**
 * Production phone-suppression backfill.
 * Dry-run unless --apply is present AND both confirmation variables are set.
 * Refuses the disposable test launcher. Does not change the disposable guard.
 *
 * Required for a write:
 *   MONGODB_URI database name smartcall_production
 *   PHONE_SUPPRESSION_TARGET_HOST equal to that URI's host
 *   PHONE_SUPPRESSION_BACKUP_CONFIRMED=true
 *   PHONE_SUPPRESSION_BACKFILL_CONFIRM=smartcall_production@<that host>
 *
 * Resume with --after <lead id>. Optional --limit <1-500> and --business <id>.
 * Output is counts and a cursor only.
 */
import mongoose from "mongoose";
import { prisma } from "@/lib/db";
import {
  assertProductionBackfillTarget,
  backfillPhoneSuppressionBatch,
} from "@/lib/privacy/phone-suppression-production-backfill";

function flag(name: string) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

let decision;
try {
  decision = assertProductionBackfillTarget({
    mongodbUri: process.env.MONGODB_URI,
    apply: process.argv.includes("--apply"),
    backupConfirmed: process.env.PHONE_SUPPRESSION_BACKUP_CONFIRMED,
    writeConfirmed: process.env.PHONE_SUPPRESSION_BACKFILL_CONFIRM,
    targetHost: process.env.PHONE_SUPPRESSION_TARGET_HOST,
    disposableRun: process.env.SMARTCALL_RUN,
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : "Refusing to backfill.");
  process.exit(1);
}

const limit = Number(flag("--limit") ?? "100");
const result = await backfillPhoneSuppressionBatch({
  dryRun: !decision.apply,
  limit: Number.isInteger(limit) ? limit : 100,
  afterId: flag("--after") ?? null,
  businessId: flag("--business"),
});
console.log(JSON.stringify({ database: decision.databaseName, ...result }));
await prisma.$disconnect().catch(() => undefined);
await mongoose.disconnect().catch(() => undefined);
