import { ConsentStatus, LeadStatus, type Lead } from "@prisma/client";

export type ContactableLead = Pick<Lead, "doNotCall" | "consentStatus" | "status">;

const BLOCKING_CONSENT: ConsentStatus[] = [ConsentStatus.DENIED, ConsentStatus.WITHDRAWN];

/** True when the workspace must not place another outbound call (or similar outreach). */
export function isOutboundBlocked(lead: ContactableLead): boolean {
  if (lead.doNotCall) return true;
  if (BLOCKING_CONSENT.includes(lead.consentStatus)) return true;
  if (lead.status === LeadStatus.NOT_INTERESTED) return true;
  return false;
}

/** Prisma `where` fragment: lead is allowed to receive an outbound call. */
export function outboundAllowedLeadWhere() {
  return {
    doNotCall: false,
    consentStatus: { notIn: BLOCKING_CONSENT },
    status: { not: LeadStatus.NOT_INTERESTED },
  };
}

/** Prisma `where` fragment: lead must be skipped. */
export function outboundBlockedLeadWhere() {
  return {
    OR: [
      { doNotCall: true },
      { consentStatus: { in: BLOCKING_CONSENT } },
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
