import {
  CampaignLeadStatus,
  ConsentStatus,
  FollowUpStatus,
  LeadStatus,
} from "@prisma/client";
import { Prisma } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { prisma, type DatabaseClient, type OptOutRequestRow } from "@/lib/db";
import { evaluateConsent, type ConsentLead } from "@/lib/calling/gate";
import { connectMongoDB } from "@/lib/mongodb";
import { OptOutRequestModel } from "@/lib/models/mongoose";
import { logPrivacyAudit, writePrivacyAudit, type PrivacyAuditName } from "@/lib/privacy/audit";
import { classifyPhone, phoneIdentityIsSuppressed, rememberPhoneIdentity } from "@/lib/privacy/phone-identity";
import { securityLog } from "@/lib/security/log";

/**
 * Suppression retention.
 * A PENDING or APPLIED row is the durable block. It is not expired by the
 * retention job and it is not deleted when its lead is deleted. The reconciler
 * may mark a missing lead APPLIED without recreating that lead. Rows are
 * removed only when the owning business is deleted. There is no TTL.
 */

const ACTIVE_FOLLOW_UP: FollowUpStatus[] = [
  FollowUpStatus.PENDING,
  FollowUpStatus.READY,
  FollowUpStatus.QUEUED,
];

const BACKOFF_MS = [0, 1_000, 5_000, 30_000, 120_000, 600_000];
const DEFAULT_BATCH = 20;
const MAX_BATCH = 50;

const SOURCE_PATTERN = /^[A-Za-z0-9_.:-]{1,80}$/;
const ACTOR_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

let indexesReady: Promise<void> | null = null;

export function ensureOptOutRequestIndexes(): Promise<void> {
  indexesReady ??= connectMongoDB().then(() => OptOutRequestModel.createIndexes()).then(() => undefined);
  return indexesReady;
}

function safeSource(value: string | null | undefined) {
  const source = value?.trim().slice(0, 80) || "unspecified";
  if (!SOURCE_PATTERN.test(source) || /\d{6,}/.test(source)) return "unspecified";
  return source;
}

function safeActor(value: string | null | undefined) {
  if (!value || !ACTOR_PATTERN.test(value)) return null;
  return value;
}

function isDuplicate(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function suppressionUnavailable() {
  return new ApiError(
    503,
    "Outbound calls are paused because suppression status could not be verified.",
    { code: "suppression_unavailable" },
  );
}

function isDue(row: OptOutRequestRow, now: Date) {
  if (!row.lastErrorAt || row.attempts <= 0) return true;
  const delay = BACKOFF_MS[Math.min(row.attempts, BACKOFF_MS.length - 1)];
  return now.getTime() - new Date(row.lastErrorAt).getTime() >= delay;
}

export async function readBlockingSuppression(
  db: DatabaseClient,
  businessId: string,
  leadId: string,
) {
  try {
    return await db.optOutRequest.findFirst({
      where: { businessId, leadId, status: { in: ["PENDING", "APPLIED"] } },
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw suppressionUnavailable();
  }
}

export async function hasBlockingSuppression(businessId: string, leadId: string, db: DatabaseClient = prisma) {
  await ensureOptOutRequestIndexes();
  return (await readBlockingSuppression(db, businessId, leadId)) != null;
}

export async function assertOutboundAuthorized(
  db: DatabaseClient,
  lead: ConsentLead & { id: string; businessId: string; phone: string },
) {
  await ensureOptOutRequestIndexes();
  const blocking = await readBlockingSuppression(db, lead.businessId, lead.id);
  if (blocking) {
    throw new ApiError(403, "This lead has opted out of calls", { code: "do_not_call" });
  }
  const classified = classifyPhone(lead.phone);
  if (classified.kind === "invalid") {
    throw new ApiError(403, "This phone number cannot be called.", { code: "do_not_call" });
  }
  if (await phoneIdentityIsSuppressed(lead.businessId, classified.canonical, db)) {
    throw new ApiError(403, "This lead has opted out of calls", { code: "do_not_call" });
  }
  const decision = evaluateConsent(lead);
  if (!decision.ok) {
    throw new ApiError(decision.status, decision.message, { code: decision.code });
  }
  return decision;
}

/**
 * Reloads the lead and checks the destination that is about to be sent.
 * The destination has to be the lead's current number and that number has
 * to be clear of both lead-id and phone-identity suppression.
 */
export async function authorizeOutboundDispatch(businessId: string, leadId: string, destination: string) {
  let lead: (ConsentLead & { id: string; businessId: string; phone: string }) | null;
  try {
    lead = await prisma.lead.findFirst({ where: { id: leadId, businessId } });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw suppressionUnavailable();
  }
  if (!lead || lead.businessId !== businessId) {
    throw new ApiError(403, "This lead has opted out of calls", { code: "do_not_call" });
  }
  await assertOutboundAuthorized(prisma, lead);
  const leadPhone = classifyPhone(lead.phone);
  const destinationPhone = classifyPhone(destination);
  if (
    leadPhone.kind === "invalid" ||
    destinationPhone.kind === "invalid" ||
    leadPhone.canonical !== destinationPhone.canonical
  ) {
    throw new ApiError(403, "This lead has opted out of calls", { code: "do_not_call" });
  }
  if (await phoneIdentityIsSuppressed(businessId, destinationPhone.canonical)) {
    throw new ApiError(403, "This lead has opted out of calls", { code: "do_not_call" });
  }
}

export async function persistOptOutRequest(input: {
  businessId: string;
  leadId: string;
  actorUserId?: string | null;
  source?: string | null;
}) {
  await ensureOptOutRequestIndexes();
  return prisma.$transaction(async (tx) => {
    const lead = await tx.lead.findFirst({
      where: { id: input.leadId, businessId: input.businessId },
      select: { id: true, phone: true },
    });
    if (!lead) throw new ApiError(404, "Lead not found");
    const locked = await tx.lead.updateMany({
      where: { id: lead.id, businessId: input.businessId, phone: lead.phone },
      data: { phone: lead.phone },
    });
    if (locked.count !== 1) {
      throw new ApiError(409, "The lead phone changed during opt-out. Submit the opt-out again.");
    }
    await rememberPhoneIdentity(tx, {
      businessId: input.businessId,
      leadId: lead.id,
      phone: lead.phone,
    });
    const data = {
      businessId: input.businessId,
      leadId: input.leadId,
      source: safeSource(input.source),
      actorUserId: safeActor(input.actorUserId),
      status: "PENDING" as const,
      requestedAt: new Date(),
      appliedAt: null,
      auditEventId: null,
      attempts: 0,
      lastErrorAt: null,
    };
    try {
      return await tx.optOutRequest.create({ data });
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      const existing = await tx.optOutRequest.findFirst({
        where: { businessId: input.businessId, leadId: input.leadId, status: "PENDING" },
      });
      if (!existing) throw error;
      return existing;
    }
  });
}

async function cancelOutreach(
  tx: DatabaseClient,
  leadId: string,
  includeCallingCampaignLeads: boolean,
) {
  await tx.followUp.updateMany({
    where: { leadId, status: { in: ACTIVE_FOLLOW_UP } },
    data: { status: FollowUpStatus.CANCELLED, skipReason: "Lead opted out" },
  });
  const campaignStatuses = includeCallingCampaignLeads
    ? [CampaignLeadStatus.PENDING, CampaignLeadStatus.CALLING]
    : [CampaignLeadStatus.PENDING];
  await tx.campaignLead.updateMany({
    where: { leadId, status: { in: campaignStatuses } },
    data: {
      status: CampaignLeadStatus.SKIPPED,
      lastOutcome: "OPTED_OUT",
      nextAttemptAt: null,
    },
  });
}

export type ApplyOutcome = {
  status: "applied" | "skipped";
  missingLead: boolean;
  businessId?: string;
  leadId?: string;
  actorUserId?: string | null;
  auditEvent?: PrivacyAuditName;
};

export async function applyOptOutRequest(
  requestId: string,
  options?: {
    now?: Date;
    reason?: string;
    auditEvent?: PrivacyAuditName;
    consentStatus?: ConsentStatus;
    includeCallingCampaignLeads?: boolean;
  },
): Promise<ApplyOutcome> {
  const now = options?.now ?? new Date();
  const reason = options?.reason?.trim().slice(0, 200) || "Customer asked not to be contacted";
  const auditEvent = options?.auditEvent ?? "LEAD_OPTED_OUT";
  const consentStatus = options?.consentStatus ?? ConsentStatus.WITHDRAWN;
  const includeCallingCampaignLeads = options?.includeCallingCampaignLeads !== false;

  const outcome = await prisma.$transaction(async (tx) => {
    const request = await tx.optOutRequest.findFirst({ where: { id: requestId } });
    if (!request || request.status !== "PENDING") {
      return { status: "skipped" as const, missingLead: false };
    }

    const lead = await tx.lead.findFirst({
      where: { id: request.leadId, businessId: request.businessId },
      select: { id: true, optedOutAt: true },
    });

    if (lead) {
      await tx.lead.update({
        where: { id: lead.id },
        data: {
          doNotCall: true,
          optedOutAt: lead.optedOutAt ?? now,
          optOutReason: reason,
          status: LeadStatus.NOT_INTERESTED,
          consentStatus,
          consentAt: now,
          consentSource: request.source,
          followUpRequired: false,
          followUpAt: null,
        },
      });
      await cancelOutreach(tx, lead.id, includeCallingCampaignLeads);
    }

    const audit = await writePrivacyAudit(tx, {
      businessId: request.businessId,
      actorUserId: request.actorUserId,
      event: auditEvent,
      resourceType: "lead",
      resourceId: request.leadId,
    });
    const marked = await tx.optOutRequest.updateMany({
      where: { id: request.id, status: "PENDING" },
      data: {
        status: "APPLIED",
        appliedAt: now,
        auditEventId: audit.id,
      },
    });
    if (marked.count !== 1) {
      throw new Error("opt_out_conflict");
    }
    return {
      status: "applied" as const,
      missingLead: !lead,
      businessId: request.businessId,
      leadId: request.leadId,
      actorUserId: request.actorUserId,
      auditEvent,
    };
  });
  logApplied(outcome);
  return outcome;
}

function logApplied(outcome: ApplyOutcome) {
  if (outcome.status !== "applied" || !outcome.businessId || !outcome.auditEvent) return;
  logPrivacyAudit({
    businessId: outcome.businessId,
    actorUserId: outcome.actorUserId,
    event: outcome.auditEvent,
    resourceType: "lead",
    resourceId: outcome.leadId ?? null,
  });
}

async function recordFailure(requestId: string) {
  await prisma.optOutRequest.updateMany({
    where: { id: requestId, status: "PENDING" },
    data: { attempts: { increment: 1 }, lastErrorAt: new Date() },
  });
}

/**
 * Stage A commits PENDING before Stage B. A failed Stage B leaves PENDING in
 * place, so later calls stay blocked. This does not report the request as
 * applied unless the audit transaction commits.
 */
export async function requestDurableOptOut(input: {
  businessId: string;
  leadId: string;
  actorUserId?: string | null;
  reason?: string | null;
  source?: string | null;
  auditEvent?: PrivacyAuditName;
  consentStatus?: ConsentStatus;
  includeCallingCampaignLeads?: boolean;
}) {
  const lead = await prisma.lead.findFirst({
    where: { id: input.leadId, businessId: input.businessId },
    select: { id: true },
  });
  if (!lead) throw new ApiError(404, "Lead not found");

  let request: OptOutRequestRow;
  try {
    try {
      request = await persistOptOutRequest(input);
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      request = await persistOptOutRequest(input);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "Opt-out could not be saved. Calls were not confirmed as blocked.", {
      code: "opt_out_not_recorded",
    });
  }

  try {
    await applyOptOutRequest(request.id, {
      reason: input.reason ?? undefined,
      auditEvent: input.auditEvent,
      consentStatus: input.consentStatus,
      includeCallingCampaignLeads: input.includeCallingCampaignLeads,
    });
  } catch (error) {
    const current = await prisma.optOutRequest.findFirst({ where: { id: request.id } }).catch(() => null);
    if (current?.status !== "APPLIED") {
      await recordFailure(request.id).catch(() => undefined);
      securityLog("warn", "privacy.opt_out", {
        action: "audit_pending",
        businessId: input.businessId,
        leadId: input.leadId,
        requestId: request.id,
      });
      throw new ApiError(
        503,
        "Opt-out is recorded and calls are blocked. The privacy audit is not confirmed yet.",
        { code: "opt_out_pending" },
      );
    }
    if (!(error instanceof Error && error.message === "opt_out_conflict")) {
      securityLog("warn", "privacy.opt_out", {
        action: "apply_conflict",
        businessId: input.businessId,
        leadId: input.leadId,
        requestId: request.id,
      });
    }
  }

  const updated = await prisma.lead.findFirst({
    where: { id: input.leadId, businessId: input.businessId },
  });
  const stored = await prisma.optOutRequest.findFirst({ where: { id: request.id } });
  if (stored?.status !== "APPLIED") {
    throw new ApiError(
      503,
      "Opt-out is recorded and calls are blocked. The privacy audit is not confirmed yet.",
      { code: "opt_out_pending" },
    );
  }
  return {
    id: input.leadId,
    doNotCall: true as const,
    optedOutAt: updated?.optedOutAt ?? stored.appliedAt,
    consentStatus: updated?.consentStatus ?? ConsentStatus.WITHDRAWN,
    consentAt: updated?.consentAt ?? stored.appliedAt,
  };
}

export async function reconcilePendingOptOuts(options?: {
  businessId?: string;
  now?: Date;
  limit?: number;
}) {
  await ensureOptOutRequestIndexes();
  const now = options?.now ?? new Date();
  const limit = Math.min(Math.max(options?.limit ?? DEFAULT_BATCH, 1), MAX_BATCH);
  const rows = await prisma.optOutRequest.findMany({
    where: {
      status: "PENDING",
      ...(options?.businessId ? { businessId: options.businessId } : {}),
    },
    orderBy: { requestedAt: "asc" },
    take: limit * 5,
  });
  const due = rows.filter((row) => isDue(row, now)).slice(0, limit);
  const summary = { scanned: rows.length, applied: 0, skipped: 0, failed: 0, missingLeads: 0 };

  for (const row of due) {
    try {
      const outcome = await applyOptOutRequest(row.id, { now });
      if (outcome.status === "applied") summary.applied += 1;
      else summary.skipped += 1;
      if (outcome.missingLead) summary.missingLeads += 1;
    } catch (error) {
      const current = await prisma.optOutRequest.findFirst({ where: { id: row.id } }).catch(() => null);
      if (current?.status === "APPLIED") {
        summary.skipped += 1;
        continue;
      }
      await recordFailure(row.id).catch(() => undefined);
      summary.failed += 1;
      const attempts = (current?.attempts ?? 0) + 1;
      securityLog(attempts >= 8 ? "error" : "warn", "privacy.opt_out", {
        action: "reconcile_failed",
        businessId: row.businessId,
        leadId: row.leadId,
        requestId: row.id,
        attempts,
        error: error instanceof Error ? error.name : "Error",
      });
    }
  }

  return summary;
}
