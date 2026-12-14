import { ConsentStatus, LeadStatus, type Lead } from "@prisma/client";

export type ContactableLead = Pick<
  Lead,
  "doNotCall" | "consentStatus" | "consentAt" | "consentVersion" | "status"
>;

const BLOCKING_CONSENT: ConsentStatus[] = [ConsentStatus.DENIED, ConsentStatus.WITHDRAWN];

/** Granted consent with a timestamp and a text version. */
export function hasRecordedConsent(lead: Pick<ContactableLead, "consentStatus" | "consentAt" | "consentVersion">): boolean {
  return (
    lead.consentStatus === ConsentStatus.GRANTED &&
    lead.consentAt instanceof Date &&
    !Number.isNaN(lead.consentAt.getTime()) &&
    Boolean(lead.consentVersion?.trim())
  );
}

/** True when the workspace must not place another outbound call (or similar outreach). */
export function isOutboundBlocked(lead: ContactableLead): boolean {
  if (lead.doNotCall) return true;
  if (BLOCKING_CONSENT.includes(lead.consentStatus)) return true;
  if (!hasRecordedConsent(lead)) return true;
  if (lead.status === LeadStatus.NOT_INTERESTED) return true;
  return false;
}

/** Prisma `where` fragment: lead is allowed to receive an outbound call. */
export function callableLeadWhere() {
  return {
    doNotCall: false,
    consentStatus: ConsentStatus.GRANTED,
    consentAt: { not: null },
    consentVersion: { not: null },
    status: { not: LeadStatus.NOT_INTERESTED },
  };
}

/** Prisma `where` fragment: lead is allowed to receive an outbound call. */
export function outboundAllowedLeadWhere() {
  return callableLeadWhere();
}

/** Prisma `where` fragment: lead must be skipped. */
export function outboundBlockedLeadWhere() {
  return {
    OR: [
      { doNotCall: true },
      { consentStatus: { not: ConsentStatus.GRANTED } },
      { consentAt: null },
      { consentVersion: null },
      { status: LeadStatus.NOT_INTERESTED },
    ],
  };
}

/**
 * Future WhatsApp / SMS / email outreach MUST call this before sending.
 * CallAI does not send WhatsApp today; this is the shared server-side gate.
 */
export function canSendOutreach(lead: ContactableLead): boolean {
  return !isOutboundBlocked(lead);
}
