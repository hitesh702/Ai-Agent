import { ConsentStatus, LeadStatus } from "@prisma/client";
import {
  isWithinCallingWindow,
  type CallingWindowConfig,
} from "@/lib/followups/schedule";
import { type EffectiveComplianceConfig } from "@/lib/privacy/config";
import { INDIA_LEGAL_CALLING_WINDOW } from "@/lib/calling/compliance";

export const INDIA_CALLING_HOURS_MESSAGE =
  "Calls are only allowed between 09:00 and 20:59 India Standard Time (Asia/Kolkata).";

export type ConsentLead = {
  doNotCall: boolean;
  status: string;
  consentStatus: string;
  consentAt: Date | null;
  consentVersion: string | null;
};

export type GateDenial = {
  ok: false;
  status: 403;
  code:
    | "do_not_call"
    | "consent_withdrawn"
    | "consent_denied"
    | "consent_required"
    | "outside_calling_hours"
    | "outside_business_hours"
    | "calling_disabled";
  message: string;
};

export type RecordedConsent = {
  ok: true;
  consentStatus: typeof ConsentStatus.GRANTED;
  consentAt: Date;
  consentVersion: string;
};

/**
 * Outbound calls require a granted consent record: status, timestamp, and
 * the version of the consent text. Missing, denied, and withdrawn consent
 * all block the call. Opt-out blocks the call as well.
 */
export function evaluateConsent(lead: ConsentLead): RecordedConsent | GateDenial {
  if (lead.doNotCall || lead.status === LeadStatus.NOT_INTERESTED) {
    return {
      ok: false,
      status: 403,
      code: "do_not_call",
      message: "This lead has opted out of calls",
    };
  }
  if (lead.consentStatus === ConsentStatus.WITHDRAWN) {
    return {
      ok: false,
      status: 403,
      code: "consent_withdrawn",
      message: "This lead's consent was withdrawn. Calls are blocked.",
    };
  }
  if (lead.consentStatus === ConsentStatus.DENIED) {
    return {
      ok: false,
      status: 403,
      code: "consent_denied",
      message: "This lead has denied consent for calls.",
    };
  }

  const version = lead.consentVersion?.trim() ?? "";
  const consentAt = lead.consentAt;
  if (
    lead.consentStatus !== ConsentStatus.GRANTED ||
    !consentAt ||
    Number.isNaN(consentAt.getTime()) ||
    !version
  ) {
    return {
      ok: false,
      status: 403,
      code: "consent_required",
      message: "This lead has not given consent for outbound calls.",
    };
  }

  return {
    ok: true,
    consentStatus: ConsentStatus.GRANTED,
    consentAt,
    consentVersion: version,
  };
}

/**
 * Legal hours are 09:00 inclusive through 21:00 exclusive in Asia/Kolkata.
 * India Standard Time has no daylight-saving shift. The business window is
 * applied as well, and it cannot widen the legal window.
 */
export function evaluateCallingHours(
  now: Date,
  businessWindow: CallingWindowConfig,
): { ok: true } | GateDenial {
  if (!isWithinCallingWindow(now, INDIA_LEGAL_CALLING_WINDOW)) {
    return {
      ok: false,
      status: 403,
      code: "outside_calling_hours",
      message: INDIA_CALLING_HOURS_MESSAGE,
    };
  }
  if (!isWithinCallingWindow(now, businessWindow)) {
    return {
      ok: false,
      status: 403,
      code: "outside_business_hours",
      message: "This call is outside the business calling window.",
    };
  }
  return { ok: true };
}

export type RecordingDecision = {
  record: boolean;
  /** Spoken before the greeting. Recording disclosure is never included. */
  opening: string | null;
  disclosureText: string | null;
};

/**
 * Vapi starts call recording when the call connects, before firstMessage is
 * spoken, and artifactPlan.recordingEnabled defaults to true. There is no
 * phone-call control that waits until after the disclosure. Recording is
 * therefore always off, including when the business settings ask for it.
 * An AI disclosure can still be spoken. A connected call is not permission
 * to record.
 *
 * Provider payload that must be sent on every outbound call:
 * recordingEnabled: false
 * artifactPlan: { recordingEnabled: false, videoRecordingEnabled: false }
 * The same two recording flags must be false on the Vapi phone number and
 * assistant in the dashboard, because an org or phone-number default of true
 * can override an omitted field. HIPAA or compliance mode that forces
 * recording on is a provider-side setting this API call cannot turn off.
 */
export function evaluateRecording(config: EffectiveComplianceConfig): RecordingDecision {
  const ai = config.aiDisclosureEnabled ? config.aiDisclosureText.trim() : "";
  return {
    record: false,
    opening: ai || null,
    disclosureText: null,
  };
}
