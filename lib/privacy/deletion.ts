import { CallStatus } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { verifyPassword } from "@/lib/auth/password";
import { clearSessionCookie } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { recordPrivacyAudit } from "@/lib/privacy/audit";
import { describeError, securityLog } from "@/lib/security/log";
import { getTelephonyProvider } from "@/lib/telephony";

const FINISHED: CallStatus[] = [CallStatus.ENDED, CallStatus.FAILED];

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
  const call = await prisma.call.findFirst({
    where: { id: input.callId, businessId: input.businessId },
    select: { id: true },
  });
  if (!call) throw new ApiError(404, "Call not found");

  await prisma.call.update({
    where: { id: call.id },
    data: { transcript: null },
  });
  await recordPrivacyAudit({
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event: "DATA_DELETED",
    resourceType: "transcript",
    resourceId: call.id,
  });
  return { id: call.id, transcriptDeleted: true };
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
  await prisma.call.update({
    where: { id: call.id },
    data: { recordingUrl: null },
  });
  await recordPrivacyAudit({
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event: "DATA_DELETED",
    resourceType: "recording",
    resourceId: call.id,
  });
  return {
    id: call.id,
    recordingDeletedLocally: true,
    providerDeletionConfirmed: providerConfirmed,
  };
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

  const result = await prisma.$transaction(async (tx) => {
    const leads = await tx.lead.deleteMany({ where: { businessId: input.businessId } });
    return { leads: leads.count };
  });

  await recordPrivacyAudit({
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event: "DATA_DELETED",
    resourceType: "customer_data",
    resourceId: input.businessId,
  });
  return result;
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

  const deleted = await prisma.call.deleteMany({
    where: {
      businessId: input.businessId,
      status: { in: FINISHED },
    },
  });

  await recordPrivacyAudit({
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event: "DATA_DELETED",
    resourceType: "call_history",
    resourceId: input.businessId,
  });

  return { calls: deleted.count, providerDeletionConfirmed: providerConfirmed };
}

export async function deleteWorkspaceTranscripts(input: {
  businessId: string;
  actorUserId: string;
}) {
  const updated = await prisma.call.updateMany({
    where: { businessId: input.businessId, transcript: { not: null } },
    data: { transcript: null },
  });
  await recordPrivacyAudit({
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event: "DATA_DELETED",
    resourceType: "transcripts",
    resourceId: input.businessId,
  });
  return { transcripts: updated.count };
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
  const updated = await prisma.call.updateMany({
    where: { businessId: input.businessId, recordingUrl: { not: null } },
    data: { recordingUrl: null },
  });
  await recordPrivacyAudit({
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event: "DATA_DELETED",
    resourceType: "recordings",
    resourceId: input.businessId,
  });
  return { recordings: updated.count, providerDeletionConfirmed: providerConfirmed };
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

  const remaining = await prisma.$transaction(async (tx) => {
    await tx.business.delete({ where: { id: business.id } });
    return tx.business.count({ where: { ownerId: input.userId } });
  });

  if (remaining === 0) {
    await prisma.user.delete({ where: { id: input.userId } });
    await clearSessionCookie();
  }

  securityLog("info", "privacy.audit", {
    event: "DATA_DELETED",
    resourceType: "business",
    resourceId: business.id,
    actorUserId: input.userId,
  });

  return { deletedBusiness: true, accountDeleted: remaining === 0 };
}
