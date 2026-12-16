import { prisma } from "@/lib/db";
import { classifyPhone, rememberPhoneIdentity } from "@/lib/privacy/phone-identity";
import { validateRequest, type Worker } from "@/lib/testing/isolated-mongo";

export type PhoneSuppressionBackfillResult = {
  dryRun: boolean;
  scanned: number;
  eligible: number;
  written: number;
  alreadyPresent: number;
  invalidPhone: number;
  unrecoverable: number;
};

/**
 * Proves the process was pointed at the disposable launcher's own mongod.
 * A database-name prefix is not accepted. This does not open a connection.
 * The check fails unless both URIs are the exact loopback URI for that
 * owned server: non-default port, local dbPath, and replica set.
 */
export function disposableBackfillOwner(env: Record<string, string | undefined>): Worker {
  const owner: Worker = {
    run: env.SMARTCALL_RUN ?? "",
    port: Number(env.SMARTCALL_PORT),
    worker: Number(env.SMARTCALL_WORKER_ID),
    pid: Number(env.SMARTCALL_MONGOD_PID),
    directory: env.SMARTCALL_DBPATH ?? "",
  };
  validateRequest(owner, env.MONGODB_URI, env.TEST_MONGODB_URI);
  return owner;
}

/**
 * Idempotent backfill for opted-out leads that still have a phone number.
 * A deleted lead's number is not reconstructed. Dry run writes nothing.
 * The executable must prove disposable-server ownership before calling this.
 */
export async function backfillPhoneSuppressions(options?: {
  businessId?: string;
  dryRun?: boolean;
}): Promise<PhoneSuppressionBackfillResult> {
  const dryRun = options?.dryRun !== false;
  const tenant = options?.businessId ? { businessId: options.businessId } : {};
  const [leads, requests] = await Promise.all([
    prisma.lead.findMany({
      where: { ...tenant, doNotCall: true },
      select: { id: true, businessId: true, phone: true },
    }),
    prisma.optOutRequest.findMany({
      where: { ...tenant, status: { in: ["PENDING", "APPLIED"] } },
      select: { businessId: true, leadId: true },
    }),
  ]);
  const byLead = new Map<string, { id: string; businessId: string; phone: string }>();
  for (const lead of leads) byLead.set(`${lead.businessId}:${lead.id}`, lead);
  const missingLeadIds = requests.filter((request) => !byLead.has(`${request.businessId}:${request.leadId}`));
  const result: PhoneSuppressionBackfillResult = {
    dryRun,
    scanned: byLead.size + missingLeadIds.length,
    eligible: 0,
    written: 0,
    alreadyPresent: 0,
    invalidPhone: 0,
    unrecoverable: missingLeadIds.length,
  };

  for (const lead of byLead.values()) {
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
