import { databaseNameFromUri } from "@/lib/db/database-name";
import { prisma } from "@/lib/db";
import { classifyPhone, rememberPhoneIdentity } from "@/lib/privacy/phone-identity";

const BATCH_MAX = 500;
const CONFIRM_VALUE = "smartcall_production";

export type ProductionBackfillDecision = {
  databaseName: string;
  apply: boolean;
};

/**
 * Refuses every target except the production database name, and refuses writes
 * until the operator confirms both the backup and the database name.
 * This function does not open a connection. The disposable-test guard is separate
 * and is not used or weakened here.
 */
function clusterHost(uri: string): string {
  return new URL(uri).hostname.toLowerCase();
}

function isLocalHost(host: string): boolean {
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  );
}

/**
 * The database name is not enough. The operator must name the same host that
 * is in MONGODB_URI, and that host cannot be a local or disposable server.
 * A write also requires the backup flag and a confirmation that includes the host.
 */
export function assertProductionBackfillTarget(input: {
  mongodbUri: string | undefined;
  apply: boolean;
  backupConfirmed: string | undefined;
  writeConfirmed: string | undefined;
  targetHost: string | undefined;
  disposableRun: string | undefined;
}): ProductionBackfillDecision {
  if (input.disposableRun?.trim()) {
    throw new Error("Refusing to backfill. This command is not the disposable test launcher.");
  }
  let databaseName = "";
  let host = "";
  try {
    databaseName = databaseNameFromUri(input.mongodbUri ?? "");
    host = clusterHost(input.mongodbUri ?? "");
  } catch {
    throw new Error("Refusing to backfill. MONGODB_URI is not a usable database URL.");
  }
  if (databaseName.toLowerCase() !== "smartcall_production") {
    throw new Error("Refusing to backfill. The database name must be smartcall_production.");
  }
  if (!host || isLocalHost(host)) {
    throw new Error("Refusing to backfill. The cluster host is not a production target.");
  }
  if ((input.targetHost?.trim().toLowerCase() ?? "") !== host) {
    throw new Error("Refusing to backfill. PHONE_SUPPRESSION_TARGET_HOST must be the exact cluster host.");
  }
  if (!input.apply) return { databaseName, apply: false };
  if (input.backupConfirmed !== "true") {
    throw new Error("Refusing to write. Confirm a backup with PHONE_SUPPRESSION_BACKUP_CONFIRMED=true.");
  }
  if (input.writeConfirmed !== `${CONFIRM_VALUE}@${host}`) {
    throw new Error("Refusing to write. PHONE_SUPPRESSION_BACKFILL_CONFIRM must name the database and the cluster host.");
  }
  return { databaseName, apply: true };
}

export type ProductionBackfillBatch = {
  dryRun: boolean;
  scanned: number;
  eligible: number;
  written: number;
  alreadyPresent: number;
  invalidPhone: number;
  nextCursor: string | null;
};

/**
 * One bounded, idempotent pass over opted-out leads that still have a phone.
 * Pass the cursor from the previous result to resume. Phone numbers are not returned.
 */
export async function backfillPhoneSuppressionBatch(options?: {
  businessId?: string;
  dryRun?: boolean;
  limit?: number;
  afterId?: string | null;
}): Promise<ProductionBackfillBatch> {
  const dryRun = options?.dryRun !== false;
  const limit = Math.min(Math.max(options?.limit ?? 100, 1), BATCH_MAX);
  const leads = await prisma.lead.findMany({
    where: {
      ...(options?.businessId ? { businessId: options.businessId } : {}),
      doNotCall: true,
      ...(options?.afterId ? { id: { gt: options.afterId } } : {}),
    },
    select: { id: true, businessId: true, phone: true },
    orderBy: { id: "asc" },
    take: limit,
  });
  const result: ProductionBackfillBatch = {
    dryRun,
    scanned: leads.length,
    eligible: 0,
    written: 0,
    alreadyPresent: 0,
    invalidPhone: 0,
    nextCursor: leads.at(-1)?.id ?? null,
  };
  for (const lead of leads) {
    if (options?.businessId && lead.businessId !== options.businessId) continue;
    const classified = classifyPhone(lead.phone);
    if (classified.kind === "invalid") {
      result.invalidPhone += 1;
      continue;
    }
    result.eligible += 1;
    if (dryRun) continue;
    const before = await prisma.phoneSuppression.count({
      where: { businessId: lead.businessId, leadId: lead.id },
    });
    await rememberPhoneIdentity(prisma, {
      businessId: lead.businessId,
      leadId: lead.id,
      phone: lead.phone,
    });
    const after = await prisma.phoneSuppression.count({
      where: { businessId: lead.businessId, leadId: lead.id },
    });
    if (after > before) result.written += 1;
    else result.alreadyPresent += 1;
  }
  return result;
}
