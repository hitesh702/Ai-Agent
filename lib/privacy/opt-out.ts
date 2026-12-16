import { ConsentStatus } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { prisma, type DatabaseClient } from "@/lib/db";
import { logPrivacyAudit, writePrivacyAudit, type PrivacyAuditName } from "@/lib/privacy/audit";
import { getDeploymentComplianceConfig } from "@/lib/privacy/config";
import { ensurePhoneSuppressionIndexes, phoneIdentityIsSuppressed } from "@/lib/privacy/phone-identity";
import {
  ensureOptOutRequestIndexes,
  readBlockingSuppression,
  requestDurableOptOut,
} from "@/lib/privacy/opt-out-request";

type AuditEvent = {
  businessId: string;
  actorUserId?: string | null;
  event: PrivacyAuditName;
  resourceType: string;
  resourceId: string;
};

/**
 * Consent grants still commit the lead change and the audit together.
 * Opt-out uses a separate durable request that blocks calls before this audit.
 */
async function commitWithAudit<T>(audit: AuditEvent, work: (tx: DatabaseClient) => Promise<T>): Promise<T> {
  const result = await prisma.$transaction(async (tx) => {
    const value = await work(tx);
    await writePrivacyAudit(tx, audit);
    return value;
  });
  logPrivacyAudit(audit);
  return result;
}

/**
 * Persists a PENDING suppression request, then applies the lead change and
 * the identifier-only audit in one transaction. Calls are blocked as soon as
 * the request is saved. A failed audit leaves that request PENDING.
 *
 * A campaign lead already marked CALLING is left in place when
 * includeCallingCampaignLeads is false, so the in-progress call's own
 * outcome can still be recorded. That flag does not cancel a call the
 * provider has already accepted.
 */
export async function optOutLead(input: {
  businessId: string;
  leadId: string;
  actorUserId?: string | null;
  reason?: string | null;
  source?: string;
}, options?: { includeCallingCampaignLeads?: boolean }) {
  if (!getDeploymentComplianceConfig().optOutEnabled) {
    throw new ApiError(400, "Opt-out is disabled for this deployment");
  }

  return requestDurableOptOut({
    businessId: input.businessId,
    leadId: input.leadId,
    actorUserId: input.actorUserId,
    reason: input.reason,
    source: input.source || "opt_out",
    auditEvent: "LEAD_OPTED_OUT",
    includeCallingCampaignLeads: options?.includeCallingCampaignLeads,
  });
}

export async function setLeadConsent(input: {
  businessId: string;
  leadId: string;
  actorUserId?: string | null;
  status: ConsentStatus;
  source?: string | null;
  version?: string | null;
}) {
  if (input.status === ConsentStatus.GRANTED && !input.version?.trim()) {
    throw new ApiError(400, "Consent version is required when consent is granted.");
  }

  const now = new Date();
  if (input.status === ConsentStatus.DENIED || input.status === ConsentStatus.WITHDRAWN) {
    const saved = await requestDurableOptOut({
      businessId: input.businessId,
      leadId: input.leadId,
      actorUserId: input.actorUserId,
      source: input.source || "workspace",
      reason: input.status === ConsentStatus.DENIED ? "Consent denied" : "Consent withdrawn",
      auditEvent: input.status === ConsentStatus.WITHDRAWN ? "CONSENT_WITHDRAWN" : "CONSENT_UPDATED",
      consentStatus: input.status,
    });
    return {
      id: saved.id,
      consentStatus: saved.consentStatus,
      consentAt: saved.consentAt,
      doNotCall: saved.doNotCall,
    };
  }

  const audit: AuditEvent = {
    businessId: input.businessId,
    actorUserId: input.actorUserId,
    event: input.status === ConsentStatus.GRANTED ? "CONSENT_GRANTED" : "CONSENT_UPDATED",
    resourceType: "lead",
    resourceId: input.leadId,
  };

  // The opt-out lookup runs inside the consent transaction. The unique index has
  // to exist first; creating that collection from inside the transaction fails.
  await ensureOptOutRequestIndexes();
  await ensurePhoneSuppressionIndexes();
  const updated = await commitWithAudit(audit, async (tx) => {
    const lead = await tx.lead.findFirst({
      where: { id: input.leadId, businessId: input.businessId },
      select: { id: true, doNotCall: true, phone: true },
    });
    if (!lead) throw new ApiError(404, "Lead not found");
    const blocking = await readBlockingSuppression(tx, input.businessId, lead.id);
    const identityBlocked = await phoneIdentityIsSuppressed(input.businessId, lead.phone, tx);
    if (input.status === ConsentStatus.GRANTED && (lead.doNotCall || blocking || identityBlocked)) {
      throw new ApiError(403, "This lead is opted out. Recording consent does not allow calls.");
    }

    // A granted update matches only while doNotCall is still false, so a
    // committed opt-out cannot be overwritten by a concurrent consent write.
    const claimed = await tx.lead.updateMany({
      where: {
        id: lead.id,
        businessId: input.businessId,
        ...(input.status === ConsentStatus.GRANTED ? { doNotCall: false } : {}),
      },
      data: {
        consentStatus: input.status,
        consentAt: now,
        consentSource: input.source?.trim().slice(0, 80) || "workspace",
        consentVersion: input.version?.trim().slice(0, 40) || null,
      },
    });
    if (claimed.count !== 1) {
      throw new ApiError(403, "This lead is opted out. Recording consent does not allow calls.");
    }
    return tx.lead.findFirstOrThrow({ where: { id: lead.id, businessId: input.businessId } });
  });

  return {
    id: updated.id,
    consentStatus: updated.consentStatus,
    consentAt: updated.consentAt,
    doNotCall: updated.doNotCall,
  };
}
