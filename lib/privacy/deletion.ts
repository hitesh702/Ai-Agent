import { CallStatus, SubscriptionStatus } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { verifyPassword } from "@/lib/auth/password";
import { clearSessionCookie } from "@/lib/auth/session";
import { cancellationFailureKind } from "@/lib/billing/cancellation";
import { prisma, type DatabaseClient } from "@/lib/db";
import { deliverEmail } from "@/lib/email/notify";
import { deletionCompletedEmail } from "@/lib/email/templates";
import { logPrivacyAudit, recordPrivacyAudit, writePrivacyAudit } from "@/lib/privacy/audit";
import { preservePhoneSuppression } from "@/lib/privacy/phone-identity";
import { reconcileRecordingDeletions, requestRecordingDeletion } from "@/lib/privacy/recording-deletion";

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
  const outcome = await requestRecordingDeletion(input);
  return {
    id: outcome.callId,
    recordingDeletedLocally: true as const,
    providerDeletionConfirmed: outcome.confirmed,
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
    if (!call.providerCallId) continue;
    const outcome = await requestRecordingDeletion({
      businessId: input.businessId,
      callId: call.id,
      actorUserId: input.actorUserId,
    });
    if (outcome.confirmed) providerConfirmed += 1;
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
  const recovered = await reconcileRecordingDeletions({ businessId: input.businessId });
  const calls = await prisma.call.findMany({
    where: { businessId: input.businessId, recordingUrl: { not: null } },
    select: { id: true, providerCallId: true },
  });
  let providerConfirmed = 0;
  for (const call of calls) {
    const outcome = await requestRecordingDeletion({
      businessId: input.businessId,
      callId: call.id,
      actorUserId: input.actorUserId,
    });
    if (outcome.confirmed) providerConfirmed += 1;
  }
  return {
    recordings: calls.length + recovered.confirmed,
    providerDeletionConfirmed: providerConfirmed + recovered.confirmed,
  };
}

export async function deleteOwnedBusiness(input: {
  businessId: string;
  userId: string;
  password: string;
  confirmName: string;
  stopCharging?: (subscriptionId: string) => Promise<void>;
}) {
  const business = await prisma.business.findFirst({
    where: { id: input.businessId, ownerId: input.userId },
    include: { owner: { select: { id: true, passwordHash: true, email: true, name: true } } },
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

  await prisma.business.updateMany({
    where: { id: business.id, ownerId: input.userId },
    data: { callingEnabled: false, followUpCallingEnabled: false },
  });
  await stopChargingBeforeDeletion(business.id, input.stopCharging ?? cancelProviderSubscription);

  await recordPrivacyAudit({
    businessId: business.id,
    actorUserId: input.userId,
    event: "DATA_DELETION_REQUESTED",
    resourceType: "business",
    resourceId: business.id,
  });

  const leads = await prisma.lead.findMany({
    where: { businessId: business.id },
    select: { id: true, phone: true, doNotCall: true },
  });
  const requests = await prisma.optOutRequest.findMany({
    where: { businessId: business.id, status: { in: ["PENDING", "APPLIED"] } },
    select: { leadId: true },
  });
  const suppressedLeadIds = new Set(requests.map((request) => request.leadId));
  for (const lead of leads) {
    if (!lead.doNotCall && !suppressedLeadIds.has(lead.id)) continue;
    await prisma.$transaction(async (tx) => {
      await preservePhoneSuppression(tx, {
        businessId: business.id,
        leadId: lead.id,
        phone: lead.phone,
      });
    });
  }
  const recorded = await prisma.call.findMany({
    where: { businessId: business.id, recordingUrl: { not: null } },
    select: { id: true },
  });
  for (const call of recorded) {
    await requestRecordingDeletion({
      businessId: business.id,
      callId: call.id,
      actorUserId: input.userId,
    });
  }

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

  const notice = deletionCompletedEmail(business.owner.name);
  await deliverEmail({ kind: "workspace-deleted", to: business.owner.email, ...notice });
  if (outcome.accountDeleted) await clearSessionCookie();
  return outcome;
}

const BILLABLE = [
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.PAST_DUE,
  SubscriptionStatus.PENDING,
];

async function cancelProviderSubscription(subscriptionId: string) {
  const billing = await import("@/lib/billing/razorpay/subscription");
  const remote = await billing.fetchRazorpaySubscription(subscriptionId);
  const status = String((remote as { status?: unknown }).status ?? "").toLowerCase();
  if (status === "cancelled" || status === "completed" || status === "expired") return;
  await billing.cancelRazorpaySubscription(subscriptionId, false);
}

async function stopChargingBeforeDeletion(
  businessId: string,
  stopCharging: (subscriptionId: string) => Promise<void>,
) {
  const subscriptions = await prisma.subscription.findMany({
    where: { businessId, status: { in: BILLABLE } },
    select: { id: true, providerSubscriptionId: true },
  });
  for (const subscription of subscriptions) {
    if (!subscription.providerSubscriptionId) continue;
    try {
      await stopCharging(subscription.providerSubscriptionId);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const kind = cancellationFailureKind(error);
      throw new ApiError(
        kind === "rejected" ? 409 : 503,
        "Billing could not be confirmed stopped, so the workspace was not deleted.",
      );
    }
    await prisma.subscription.updateMany({
      where: { id: subscription.id, businessId, status: { in: BILLABLE } },
      data: { status: SubscriptionStatus.CANCELLED, cancelAtCycleEnd: false },
    });
  }
}
