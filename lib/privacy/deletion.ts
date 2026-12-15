import { CallStatus } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { verifyPassword } from "@/lib/auth/password";
import { clearSessionCookie } from "@/lib/auth/session";
import { prisma, type DatabaseClient } from "@/lib/db";
import { logPrivacyAudit, recordPrivacyAudit, writePrivacyAudit } from "@/lib/privacy/audit";
import { preservePhoneSuppression } from "@/lib/privacy/phone-identity";
import { describeError, securityLog } from "@/lib/security/log";
import { getTelephonyProvider } from "@/lib/telephony";

const FINISHED: CallStatus[] = [CallStatus.ENDED, CallStatus.FAILED];

type CompletionAudit = {
  businessId: string;
  actorUserId?: string | null;
  resourceType: string;
  resourceId: string;
};

/**
 * Runs the deletion and its completion audit in one transaction.
 * A retry aborts the previous attempt, so only the committed attempt keeps
 * a completion row. The application log runs after commit.
 */
async function commitDeletion<T>(audit: CompletionAudit, work: (tx: DatabaseClient) => Promise<T>): Promise<T> {
  const result = await prisma.$transaction(async (tx) => {
    const value = await work(tx);
    await writePrivacyAudit(tx, {
      businessId: audit.businessId,
      actorUserId: audit.actorUserId,
      event: "DATA_DELETED",
      resourceType: audit.resourceType,
      resourceId: audit.resourceId,
    });
    return value;
  });
  logPrivacyAudit({
    businessId: audit.businessId,
    actorUserId: audit.actorUserId,
    event: "DATA_DELETED",
    resourceType: audit.resourceType,
    resourceId: audit.resourceId,
  });
  return result;
}

async function tryDeleteProviderArtifacts(providerCallId: string | null): Promise<boolean> {
  if (!providerCallId) return false;
  const provider = getTelephonyProvider();
  if (!provider.deleteCallArtifacts) return false;
  try {
    const result = await provider.deleteCallArtifacts(providerCallId);
    return result.confirmed === true;
  } catch (error) {
    securityLog("warn", "provider.error", {
      action: "deleteCallArtifacts",
      error: describeError(error),
    });
    return false;
  }
}

export async function clearCallTranscript(input: {
  businessId: string;
  callId: string;
  actorUserId?: string | null;
}) {
  return commitDeletion(
    {
      businessId: input.businessId,
      actorUserId: input.actorUserId,
      resourceType: "transcript",
      resourceId: input.callId,
    },
    async (tx) => {
      const call = await tx.call.findFirst({
        where: { id: input.callId, businessId: input.businessId },
        select: { id: true },
      });
      if (!call) throw new ApiError(404, "Call not found");
      await tx.call.update({
        where: { id: call.id },
        data: { transcript: null },
      });
      return { id: call.id, transcriptDeleted: true as const };
    },
  );
}

export async function clearCallRecording(input: {
  businessId: string;
  callId: string;
  actorUserId?: string | null;
}) {
  const call = await prisma.call.findFirst({
    where: { id: input.callId, businessId: input.businessId },
    select: { id: true, providerCallId: true, recordingUrl: true },
  });
  if (!call) throw new ApiError(404, "Call not found");

  const providerConfirmed = await tryDeleteProviderArtifacts(call.providerCallId);
  return commitDeletion(
    {
      businessId: input.businessId,
      actorUserId: input.actorUserId,
      resourceType: "recording",
      resourceId: call.id,
    },
    async (tx) => {
      const current = await tx.call.findFirst({
        where: { id: call.id, businessId: input.businessId },
        select: { id: true },
      });
      if (!current) throw new ApiError(404, "Call not found");
      await tx.call.update({
        where: { id: current.id },
        data: { recordingUrl: null },
      });
      return {
        id: current.id,
        recordingDeletedLocally: true as const,
        providerDeletionConfirmed: providerConfirmed,
      };
    },
  );
}

export async function deleteWorkspaceCustomerData(input: {
  businessId: string;
  actorUserId: string;
}) {
  await recordPrivacyAudit({
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event: "DATA_DELETION_REQUESTED",
    resourceType: "customer_data",
    resourceId: input.businessId,
  });

  return commitDeletion(
    {
      businessId: input.businessId,
      actorUserId: input.actorUserId,
      resourceType: "customer_data",
      resourceId: input.businessId,
    },
    async (tx) => {
      // Lead deletion does not remove opt_out_requests or phone_suppressions.
      // Opted-out phones are preserved first, so deleting the lead cannot
      // drop the only copy of a number that has not been backfilled yet.
      const leads = await tx.lead.findMany({
        where: { businessId: input.businessId },
        select: { id: true, phone: true, doNotCall: true },
      });
      const requests = await tx.optOutRequest.findMany({
        where: { businessId: input.businessId, status: { in: ["PENDING", "APPLIED"] } },
        select: { leadId: true },
      });
      const suppressedLeadIds = new Set(requests.map((request) => request.leadId));
      for (const lead of leads) {
        if (!lead.doNotCall && !suppressedLeadIds.has(lead.id)) continue;
        await preservePhoneSuppression(tx, {
          businessId: input.businessId,
          leadId: lead.id,
          phone: lead.phone,
        });
      }
      const deleted = await tx.lead.deleteMany({ where: { businessId: input.businessId } });
      return { leads: deleted.count };
    },
  );
}

export async function deleteWorkspaceCallHistory(input: {
  businessId: string;
  actorUserId: string;
}) {
  await recordPrivacyAudit({
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event: "DATA_DELETION_REQUESTED",
    resourceType: "call_history",
    resourceId: input.businessId,
  });

  const calls = await prisma.call.findMany({
    where: { businessId: input.businessId, status: { in: FINISHED } },
    select: { id: true, providerCallId: true },
  });

  let providerConfirmed = 0;
  for (const call of calls) {
    if (await tryDeleteProviderArtifacts(call.providerCallId)) providerConfirmed += 1;
  }

  const ids = calls.map((call) => call.id);
  const deleted = await commitDeletion(
    {
      businessId: input.businessId,
      actorUserId: input.actorUserId,
      resourceType: "call_history",
      resourceId: input.businessId,
    },
    async (tx) => tx.call.deleteMany({
      where: {
        businessId: input.businessId,
        id: { in: ids },
        status: { in: FINISHED },
      },
    }),
  );

  return { calls: deleted.count, providerDeletionConfirmed: providerConfirmed };
}

export async function deleteWorkspaceTranscripts(input: {
  businessId: string;
  actorUserId: string;
}) {
  return commitDeletion(
    {
      businessId: input.businessId,
      actorUserId: input.actorUserId,
      resourceType: "transcripts",
      resourceId: input.businessId,
    },
    async (tx) => {
      const updated = await tx.call.updateMany({
        where: { businessId: input.businessId, transcript: { not: null } },
        data: { transcript: null },
      });
      return { transcripts: updated.count };
    },
  );
}

export async function deleteWorkspaceRecordings(input: {
  businessId: string;
  actorUserId: string;
}) {
  const calls = await prisma.call.findMany({
    where: { businessId: input.businessId, recordingUrl: { not: null } },
    select: { id: true, providerCallId: true },
  });
  let providerConfirmed = 0;
  for (const call of calls) {
    if (await tryDeleteProviderArtifacts(call.providerCallId)) providerConfirmed += 1;
  }
  const ids = calls.map((call) => call.id);
  return commitDeletion(
    {
      businessId: input.businessId,
      actorUserId: input.actorUserId,
      resourceType: "recordings",
      resourceId: input.businessId,
    },
    async (tx) => {
      const updated = await tx.call.updateMany({
        where: { businessId: input.businessId, id: { in: ids }, recordingUrl: { not: null } },
        data: { recordingUrl: null },
      });
      return { recordings: updated.count, providerDeletionConfirmed: providerConfirmed };
    },
  );
}

export async function deleteOwnedBusiness(input: {
  businessId: string;
  userId: string;
  password: string;
  confirmName: string;
}) {
  const business = await prisma.business.findFirst({
    where: { id: input.businessId, ownerId: input.userId },
    include: { owner: { select: { id: true, passwordHash: true } } },
  });
  if (!business) throw new ApiError(404, "Business not found");
  if (business.name.trim() !== input.confirmName.trim()) {
    throw new ApiError(400, "Business name confirmation does not match");
  }
  if (!business.owner.passwordHash) {
    throw new ApiError(400, "This account cannot confirm deletion with a password");
  }
  const ok = await verifyPassword(input.password, business.owner.passwordHash);
  if (!ok) throw new ApiError(401, "Password is incorrect");

  await recordPrivacyAudit({
    businessId: business.id,
    actorUserId: input.userId,
    event: "DATA_DELETION_REQUESTED",
    resourceType: "business",
    resourceId: business.id,
  });

  const outcome = await commitDeletion(
    {
      businessId: business.id,
      actorUserId: input.userId,
      resourceType: "business",
      resourceId: business.id,
    },
    async (tx) => {
      const owned = await tx.business.findFirst({
        where: { id: business.id, ownerId: input.userId },
        select: { id: true },
      });
      if (!owned) throw new ApiError(404, "Business not found");
      await tx.business.delete({ where: { id: business.id } });
      const remaining = await tx.business.count({ where: { ownerId: input.userId } });
      if (remaining === 0) await tx.user.delete({ where: { id: input.userId } });
      return { deletedBusiness: true as const, accountDeleted: remaining === 0 };
    },
  );

  if (outcome.accountDeleted) await clearSessionCookie();
  return outcome;
}
