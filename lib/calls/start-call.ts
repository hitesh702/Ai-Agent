import { CallStatus, LeadStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getTelephonyProvider, toE164Phone } from "@/lib/telephony";
import { ApiError } from "@/lib/api/http";
import { reserveCallMinute } from "@/lib/billing/capacity";
import { saveCallEvidence } from "@/lib/calling/call-evidence";
import { acquireDialLock, releaseDialLock } from "@/lib/calling/dial-lock";
import { evaluateCallingHours, evaluateRecording } from "@/lib/calling/gate";
import { assertOutboundAuthorized, authorizeOutboundDispatch } from "@/lib/privacy/opt-out-request";
import { createId } from "@/lib/models/ids";
import type { TelephonyProvider } from "@/lib/telephony/types";
import { describeError, securityLog } from "@/lib/security/log";
import { ProviderStartError } from "@/lib/telephony/provider-errors";
import { callableLeadWhere } from "@/lib/privacy/contact";
import { getEffectiveComplianceConfig } from "@/lib/privacy/config";
import type { CallingWindowConfig } from "@/lib/followups/schedule";

const ACTIVE_CALL_GUARD_MS = 15 * 60 * 1000;

function toCallApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof ProviderStartError) {
    return new ApiError(error.httpStatus, error.message, { code: error.code });
  }
  return new ApiError(
    502,
    "The voice provider could not start this call. Please try again.",
    { code: "provider_rejected" },
  );
}

function logProviderFailure(
  error: unknown,
  fields: { stage: string; callId?: string },
) {
  const providerError = error instanceof ProviderStartError ? error : undefined;
  securityLog("error", "provider.error", {
    action: "startOutboundCall",
    stage: providerError?.stage ?? fields.stage,
    callId: fields.callId,
    code: providerError?.code,
    providerStatus: providerError?.providerStatus,
    providerMessage: providerError?.providerMessage,
    error: describeError(error),
  });
}

export async function startOutboundCallForBusiness(input: {
  businessId: string;
  agentId: string;
  leadId: string;
  sourceFollowUpId?: string;
  campaignLeadId?: string;
}, options?: { provider?: TelephonyProvider; minuteHoldMs?: number; now?: Date }) {
  if (process.env.SMARTCALL_SMOKE === "1" && !options?.provider) {
    throw new ApiError(503, "Telephony is disabled for an isolated runtime check.");
  }
  const provider = options?.provider ?? getTelephonyProvider();
  if (!provider.isConfigured()) {
    throw new ApiError(
      503,
      "Telephony is not configured. Set VAPI_API_KEY and VAPI_PHONE_NUMBER_ID.",
    );
  }

  const [agent, lead, knowledge, business] = await Promise.all([
    prisma.agent.findFirst({
      where: { id: input.agentId, businessId: input.businessId },
    }),
    prisma.lead.findFirst({
      where: { id: input.leadId, businessId: input.businessId },
    }),
    prisma.businessKnowledge.findMany({
      where: { businessId: input.businessId, active: true },
    }),
    prisma.business.findUnique({ where: { id: input.businessId } }),
  ]);

  if (!business) throw new ApiError(404, "Business not found");
  if (!agent) throw new ApiError(404, "Agent not found");
  if (!lead) throw new ApiError(404, "Lead not found");
  if (!agent.active) throw new ApiError(400, "Agent is inactive");
  if (!business.callingEnabled) {
    throw new ApiError(403, "Calling is turned off for this business", { code: "calling_disabled" });
  }

  const consent = await assertOutboundAuthorized(prisma, lead);

  const now = options?.now ?? new Date();
  const businessWindow: CallingWindowConfig = {
    timezone: business.timezone || "Asia/Kolkata",
    callingWindowStart: business.callingWindowStart || "09:00",
    callingWindowEnd: business.callingWindowEnd || "20:00",
    callingDays: business.callingDays || "1,2,3,4,5,6,7",
  };
  const hours = evaluateCallingHours(now, businessWindow);
  if (!hours.ok) {
    throw new ApiError(hours.status, hours.message, { code: hours.code });
  }

  const compliance = getEffectiveComplianceConfig(business);
  const recording = evaluateRecording(compliance);

  const activeCall = await prisma.call.findFirst({
    where: {
      leadId: lead.id,
      status: {
        in: [CallStatus.QUEUED, CallStatus.RINGING, CallStatus.IN_PROGRESS],
      },
      createdAt: { gte: new Date(Date.now() - ACTIVE_CALL_GUARD_MS) },
    },
    select: { id: true },
  });
  if (activeCall) {
    throw new ApiError(409, "This lead already has a call in progress");
  }

  try {
    provider.validateOutboundConfig?.();
  } catch (error) {
    logProviderFailure(error, { stage: "configuration" });
    throw toCallApiError(error);
  }

  const callId = createId();
  const locked = await acquireDialLock({
    leadId: lead.id,
    businessId: business.id,
    callId,
  });
  if (!locked) {
    throw new ApiError(409, "This lead already has a call in progress", { code: "duplicate_call" });
  }

  let minuteHold;
  try {
    minuteHold = await reserveCallMinute(business.id, callId, options?.minuteHoldMs);
  } catch (error) {
    await releaseDialLock(lead.id, callId);
    throw error;
  }
  let call;
  try {
    call = await prisma.call.create({
      data: {
        id: callId,
        businessId: business.id,
        agentId: agent.id,
        leadId: lead.id,
        status: CallStatus.QUEUED,
        provider: provider.name,
        sourceFollowUpId: input.sourceFollowUpId ?? null,
        campaignLeadId: input.campaignLeadId ?? null,
      },
    });
  } catch (error) {
    await minuteHold.release();
    await releaseDialLock(lead.id, callId);
    throw error;
  }

  try {
    await saveCallEvidence({
      callId: call.id,
      businessId: business.id,
      leadId: lead.id,
      consentStatus: consent.consentStatus,
      consentAt: consent.consentAt,
      consentVersion: consent.consentVersion,
      recordingAuthorized: recording.record,
      recordingDisclosureText: recording.disclosureText,
    });
  } catch (error) {
    await minuteHold.release();
    await releaseDialLock(lead.id, callId);
    await prisma.call.update({
      where: { id: call.id },
      data: {
        status: CallStatus.FAILED,
        errorMessage: "Call compliance evidence could not be saved",
        endedAt: new Date(),
      },
    });
    throw error;
  }

  const serverUrl =
    process.env.VAPI_SERVER_URL?.trim() || process.env.APP_URL?.trim();

  try {
    // Last database check before the provider request. A call the provider
    // has already accepted cannot be cancelled by this update.
    const claimed = await prisma.lead.updateMany({
      where: { id: lead.id, businessId: business.id, ...callableLeadWhere() },
      data: { status: LeadStatus.CALLING },
    });
    if (claimed.count !== 1) {
      const current = await prisma.lead.findFirst({
        where: { id: lead.id, businessId: business.id },
      });
      if (current) await assertOutboundAuthorized(prisma, current);
      throw new ApiError(403, "This lead has opted out of calls", { code: "do_not_call" });
    }

    const destination = toE164Phone(lead.phone);
    const result = await provider.startOutboundCall({
      callId: call.id,
      customerNumber: destination,
      customerName: lead.name,
      agent,
      business,
      lead,
      knowledge,
      serverUrl,
      opening: recording.opening,
      recordingEnabled: recording.record,
      authorizeDispatch: () => authorizeOutboundDispatch(business.id, lead.id, destination),
    });

    return prisma.call.update({
      where: { id: call.id },
      data: {
        providerCallId: result.providerCallId,
        status: CallStatus.RINGING,
        startedAt: new Date(),
      },
      include: { agent: true, lead: true, result: true },
    });
  } catch (error) {
    await prisma.call.update({
      where: { id: call.id },
      data: {
        status: CallStatus.FAILED,
        errorMessage: toCallApiError(error).message,
        endedAt: new Date(),
      },
    });
    await prisma.lead.updateMany({
      where: {
        id: lead.id,
        businessId: business.id,
        doNotCall: false,
        status: LeadStatus.CALLING,
      },
      data: { status: LeadStatus.NO_RESPONSE },
    });
    await minuteHold.release();
    await releaseDialLock(lead.id, call.id);
    logProviderFailure(error, { stage: "create_call", callId: call.id });
    throw toCallApiError(error);
  }
}
