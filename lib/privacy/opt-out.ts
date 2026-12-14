import {
  CampaignLeadStatus,
  ConsentStatus,
  FollowUpStatus,
  LeadStatus,
  type Prisma,
} from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { prisma } from "@/lib/db";
import { recordPrivacyAudit } from "@/lib/privacy/audit";
import { getDeploymentComplianceConfig } from "@/lib/privacy/config";

const ACTIVE_FOLLOW_UP: FollowUpStatus[] = [
  FollowUpStatus.PENDING,
  FollowUpStatus.READY,
  FollowUpStatus.QUEUED,
];

async function cancelOutreachForLead(
  tx: Prisma.TransactionClient,
  leadId: string,
  reason: string,
) {
  await tx.followUp.updateMany({
    where: { leadId, status: { in: ACTIVE_FOLLOW_UP } },
    data: { status: FollowUpStatus.CANCELLED, skipReason: reason },
  });
  await tx.campaignLead.updateMany({
    where: {
      leadId,
      status: { in: [CampaignLeadStatus.PENDING, CampaignLeadStatus.CALLING] },
    },
    data: {
      status: CampaignLeadStatus.SKIPPED,
      lastOutcome: "OPTED_OUT",
      nextAttemptAt: null,
    },
  });
}

/**
 * Marks a lead as opted out for the owning tenant. Idempotent.
 * Does not store the conversation that triggered the request.
 */
export async function optOutLead(input: {
  businessId: string;
  leadId: string;
  actorUserId?: string | null;
  reason?: string | null;
  source?: string;
}) {
  if (!getDeploymentComplianceConfig().optOutEnabled) {
    throw new ApiError(400, "Opt-out is disabled for this deployment");
  }

  const lead = await prisma.lead.findFirst({
    where: { id: input.leadId, businessId: input.businessId },
    select: { id: true, doNotCall: true, optedOutAt: true },
  });
  if (!lead) throw new ApiError(404, "Lead not found");

  const now = new Date();
  const reason = input.reason?.trim().slice(0, 200) || "Customer asked not to be contacted";

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.lead.update({
      where: { id: lead.id },
      data: {
        doNotCall: true,
        optedOutAt: lead.optedOutAt ?? now,
        optOutReason: reason,
        status: LeadStatus.NOT_INTERESTED,
        consentStatus: ConsentStatus.WITHDRAWN,
        consentAt: now,
        consentSource: input.source?.slice(0, 80) || "opt_out",
        followUpRequired: false,
        followUpAt: null,
      },
    });
    await cancelOutreachForLead(tx, lead.id, "Lead opted out");
    return row;
  });

  await recordPrivacyAudit({
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event: "LEAD_OPTED_OUT",
    resourceType: "lead",
    resourceId: lead.id,
  });

  return {
    id: updated.id,
    doNotCall: updated.doNotCall,
    optedOutAt: updated.optedOutAt,
    consentStatus: updated.consentStatus,
  };
}

export async function setLeadConsent(input: {
  businessId: string;
  leadId: string;
  actorUserId?: string | null;
  status: ConsentStatus;
  source?: string | null;
  version?: string | null;
}) {
  const lead = await prisma.lead.findFirst({
    where: { id: input.leadId, businessId: input.businessId },
    select: { id: true, doNotCall: true, optedOutAt: true },
  });
  if (!lead) throw new ApiError(404, "Lead not found");
  if (input.status === ConsentStatus.GRANTED && lead.doNotCall) {
    throw new ApiError(403, "This lead is opted out. Recording consent does not allow calls.");
  }
  if (input.status === ConsentStatus.GRANTED && !input.version?.trim()) {
    throw new ApiError(400, "Consent version is required when consent is granted.");
  }

  const now = new Date();
  const blocks = input.status === ConsentStatus.DENIED || input.status === ConsentStatus.WITHDRAWN;

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.lead.update({
      where: { id: lead.id },
      data: {
        consentStatus: input.status,
        consentAt: now,
        consentSource: input.source?.trim().slice(0, 80) || "workspace",
        consentVersion: input.version?.trim().slice(0, 40) || null,
        ...(blocks
          ? {
              doNotCall: true,
              optedOutAt: lead.optedOutAt ?? now,
              optOutReason:
                input.status === ConsentStatus.DENIED ? "Consent denied" : "Consent withdrawn",
              status: LeadStatus.NOT_INTERESTED,
              followUpRequired: false,
              followUpAt: null,
            }
          : {}),
      },
    });
    if (blocks) {
      await cancelOutreachForLead(tx, lead.id, "Consent withdrawn or denied");
    }
    return row;
  });

  await recordPrivacyAudit({
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event:
      input.status === ConsentStatus.GRANTED
        ? "CONSENT_GRANTED"
        : input.status === ConsentStatus.WITHDRAWN
          ? "CONSENT_WITHDRAWN"
          : "CONSENT_UPDATED",
    resourceType: "lead",
    resourceId: lead.id,
  });

  return {
    id: updated.id,
    consentStatus: updated.consentStatus,
    consentAt: updated.consentAt,
    doNotCall: updated.doNotCall,
  };
}
