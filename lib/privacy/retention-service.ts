import { AppointmentStatus, CallStatus, CampaignLeadStatus, CampaignStatus, FollowUpStatus, Prisma } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { prisma } from "@/lib/db";
import { hasBlockingSuppression } from "@/lib/privacy/opt-out-request";
import { preservePhoneSuppression } from "@/lib/privacy/phone-identity";
import { recordPrivacyAudit } from "@/lib/privacy/audit";
import { cutoffFromDays, getRetentionPolicy } from "@/lib/privacy/retention";
import { describeError, securityLog } from "@/lib/security/log";

const FINISHED_CALLS: CallStatus[] = [CallStatus.ENDED, CallStatus.FAILED];

export type RetentionRunResult = {
  transcriptsCleared: number;
  recordingsCleared: number;
  callMetadataRedacted: number;
  leadsAnonymized: number;
  logsDeleted: number;
  auditDeleted: number;
};

/**
 * Applies retention to one tenant (or every tenant when businessId is omitted).
 * Never deletes in-progress calls, future appointments, or another tenant's rows.
 * Idempotent: already-cleared fields are skipped.
 */
export async function runRetentionJob(options: {
  businessId?: string;
  now?: Date;
  /** Caps lead and call scans for one scheduled pass. Omit it for the existing full pass. */
  limit?: number;
} = {}): Promise<RetentionRunResult> {
  const now = options.now ?? new Date();
  const policy = getRetentionPolicy();
  const tenant = options.businessId ? { businessId: options.businessId } : {};

  const result: RetentionRunResult = {
    transcriptsCleared: 0,
    recordingsCleared: 0,
    callMetadataRedacted: 0,
    leadsAnonymized: 0,
    logsDeleted: 0,
    auditDeleted: 0,
  };

  const transcriptCutoff = cutoffFromDays(policy.transcriptDays, now);
  if (transcriptCutoff) {
    const updated = await prisma.call.updateMany({
      where: {
        ...tenant,
        status: { in: FINISHED_CALLS },
        createdAt: { lt: transcriptCutoff },
        transcript: { not: null },
      },
      data: { transcript: null },
    });
    result.transcriptsCleared = updated.count;
  }

  const recordingCutoff = cutoffFromDays(policy.recordingDays, now);
  if (recordingCutoff) {
    const updated = await prisma.call.updateMany({
      where: {
        ...tenant,
        status: { in: FINISHED_CALLS },
        createdAt: { lt: recordingCutoff },
        recordingUrl: { not: null },
      },
      data: { recordingUrl: null },
    });
    result.recordingsCleared = updated.count;
  }

  const callCutoff = cutoffFromDays(policy.callMetadataDays, now);
  if (callCutoff) {
    const calls = await prisma.call.findMany({
      where: {
        ...tenant,
        status: { in: FINISHED_CALLS },
        createdAt: { lt: callCutoff },
        OR: [
          { summary: { not: null } },
          { errorMessage: { not: null } },
          { endedReason: { not: null } },
        ],
      },
      select: { id: true },
      ...(options.limit ? { take: options.limit } : {}),
    });
    if (calls.length) {
      const ids = calls.map((c) => c.id);
      await prisma.$transaction(async (tx) => {
        await tx.call.updateMany({
          where: { id: { in: ids } },
          data: { summary: null, errorMessage: null, endedReason: null, transcript: null, recordingUrl: null },
        });
        await tx.callResult.updateMany({
          where: { callId: { in: ids } },
          data: {
            summary: null,
            requirement: null,
            customerName: null,
            objections: Prisma.DbNull,
            customerSentiment: null,
          },
        });
      });
      result.callMetadataRedacted = ids.length;
    }
  }

  const leadCutoff = cutoffFromDays(policy.leadDays, now);
  if (leadCutoff) {
    const stale = await prisma.lead.findMany({
      where: {
        ...tenant,
        createdAt: { lt: leadCutoff },
        NOT: { name: "[deleted]" },
        calls: {
          none: {
            status: { in: [CallStatus.QUEUED, CallStatus.RINGING, CallStatus.IN_PROGRESS] },
          },
        },
        appointments: {
          none: {
            status: { in: [AppointmentStatus.SCHEDULED, AppointmentStatus.CONFIRMED] },
            date: { gte: now },
          },
        },
        followUps: {
          none: {
            status: { in: [FollowUpStatus.PENDING, FollowUpStatus.READY, FollowUpStatus.QUEUED] },
          },
        },
        campaignLeads: {
          none: {
            status: { in: [CampaignLeadStatus.PENDING, CampaignLeadStatus.CALLING] },
            campaign: { status: CampaignStatus.RUNNING },
          },
        },
      },
      select: { id: true, businessId: true, phone: true, doNotCall: true },
      take: options.limit ?? 200,
    });

    for (const lead of stale) {
      const optedOut = lead.doNotCall || (await hasBlockingSuppression(lead.businessId, lead.id));
      if (optedOut) {
        try {
          await preservePhoneSuppression(prisma, {
            businessId: lead.businessId,
            leadId: lead.id,
            phone: lead.phone,
          });
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 400)) {
            securityLog("warn", "privacy.opt_out", {
              action: "retention_preserve_failed",
              businessId: lead.businessId,
              leadId: lead.id,
              error: describeError(error),
            });
            continue;
          }
        }
      }
      await prisma.lead.update({
        where: { id: lead.id },
        data: {
          name: "[deleted]",
          phone: "0000000000",
          email: null,
          notes: null,
          followUpNote: null,
          company: null,
          assignedTo: null,
        },
      });
      result.leadsAnonymized += 1;
    }
  }

  const logCutoff = cutoffFromDays(policy.logDays, now);
  if (logCutoff) {
    const logs = await prisma.rateLimit.deleteMany({
      where: { resetAt: { lt: logCutoff } },
    });
    result.logsDeleted = logs.count;
    // Privacy audit rows, opt-out requests, phone suppressions, and recording
    // deletion records are kept. A retention pass must not erase the proof that
    // an opt-out or deletion was requested.
    result.auditDeleted = 0;
  }

  if (options.businessId) {
    try {
      await recordPrivacyAudit({
        businessId: options.businessId,
        event: "RETENTION_RUN",
        resourceType: "retention",
        resourceId: options.businessId,
      });
    } catch (error) {
      securityLog("warn", "server.error", { action: "retention.audit", error: describeError(error) });
    }
  }

  securityLog("info", "privacy.audit", {
    event: "RETENTION_RUN",
    businessId: options.businessId ?? "all",
    transcriptsCleared: result.transcriptsCleared,
    recordingsCleared: result.recordingsCleared,
    callMetadataRedacted: result.callMetadataRedacted,
    leadsAnonymized: result.leadsAnonymized,
    logsDeleted: result.logsDeleted,
  });

  return result;
}
