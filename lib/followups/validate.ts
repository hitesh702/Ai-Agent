import { FollowUpStatus, LeadStatus } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import { prisma } from "@/lib/db";
import { isTelephonyConfigured } from "@/lib/telephony";
import {
  callingWindowsFor,
  isCallablePhone,
  isWithinAllWindows,
  nextTimeInAllWindows,
} from "@/lib/calling/compliance";
import { assertOutboundAuthorized } from "@/lib/privacy/opt-out-request";
import { isWithinCallingWindow, type CallingWindowConfig } from "./schedule";

export type FollowUpValidationResult =
  | { ok: true; agentId: string }
  | {
      ok: false;
      action: "cancel" | "skip" | "reschedule" | "retry_later";
      reason: string;
      rescheduleAt?: Date;
    };

export async function validateFollowUpForCalling(
  followUpId: string,
  now = new Date(),
): Promise<FollowUpValidationResult> {
  const followUp = await prisma.followUp.findUnique({
    where: { id: followUpId },
    include: {
      business: true,
      lead: true,
      agent: true,
    },
  });

  if (!followUp) {
    return { ok: false, action: "skip", reason: "Follow-up not found" };
  }

  if (
    followUp.status === FollowUpStatus.CANCELLED ||
    followUp.status === FollowUpStatus.COMPLETED ||
    followUp.status === FollowUpStatus.SKIPPED
  ) {
    return {
      ok: false,
      action: "skip",
      reason: `Follow-up already ${followUp.status}`,
    };
  }

  const business = followUp.business;
  const lead = followUp.lead;

  if (!lead) {
    return { ok: false, action: "skip", reason: "Lead missing" };
  }

  if (!isCallablePhone(lead.phone)) {
    return {
      ok: false,
      action: "cancel",
      reason: "Lead phone number is not a valid callable number",
    };
  }

  try {
    await assertOutboundAuthorized(prisma, lead);
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) {
      return {
        ok: false,
        action: "retry_later",
        reason: "Suppression status could not be verified",
        rescheduleAt: new Date(now.getTime() + 5 * 60 * 1000),
      };
    }
    if (error instanceof ApiError) {
      return { ok: false, action: "cancel", reason: error.message };
    }
    return {
      ok: false,
      action: "retry_later",
      reason: "Suppression status could not be verified",
      rescheduleAt: new Date(now.getTime() + 5 * 60 * 1000),
    };
  }

  if (lead.status === LeadStatus.CONVERTED) {
    return {
      ok: false,
      action: "skip",
      reason: "Lead already converted",
    };
  }

  if (!business.callingEnabled) {
    return {
      ok: false,
      action: "retry_later",
      reason: "Business calling is disabled",
      rescheduleAt: new Date(now.getTime() + 60 * 60 * 1000),
    };
  }

  if (!business.followUpCallingEnabled) {
    return {
      ok: false,
      action: "cancel",
      reason: "Follow-up calling is disabled for this business",
    };
  }

  if (!isTelephonyConfigured()) {
    return {
      ok: false,
      action: "retry_later",
      reason: "Telephony provider is not configured",
      rescheduleAt: new Date(now.getTime() + 30 * 60 * 1000),
    };
  }

  const windowConfig: CallingWindowConfig = {
    timezone: business.timezone || "Asia/Kolkata",
    callingWindowStart: business.callingWindowStart || "09:00",
    callingWindowEnd: business.callingWindowEnd || "20:00",
    callingDays: business.callingDays || "1,2,3,4,5,6",
  };

  const windows = callingWindowsFor(lead.phone, windowConfig);
  if (!isWithinAllWindows(now, windows)) {
    return {
      ok: false,
      action: "reschedule",
      reason: isWithinCallingWindow(now, windowConfig)
        ? "Outside legal calling hours (09:00–21:00 IST)"
        : "Outside business calling hours",
      rescheduleAt: nextTimeInAllWindows(now, windows),
    };
  }

  const maxAttempts = business.maxFollowUpAttempts ?? 3;
  if (followUp.attempts >= maxAttempts) {
    return {
      ok: false,
      action: "skip",
      reason: `Maximum follow-up attempts reached (${maxAttempts})`,
    };
  }

  // Resolve agent: prefer follow-up agent, else any active agent for business
  let agentId = followUp.agentId;
  if (agentId) {
    const agent = await prisma.agent.findFirst({
      where: {
        id: agentId,
        businessId: business.id,
        active: true,
      },
    });
    if (!agent) agentId = null;
  }

  if (!agentId) {
    const fallback = await prisma.agent.findFirst({
      where: { businessId: business.id, active: true },
      orderBy: { createdAt: "asc" },
    });
    if (!fallback) {
      return {
        ok: false,
        action: "retry_later",
        reason: "No active AI agent configured",
        rescheduleAt: new Date(now.getTime() + 60 * 60 * 1000),
      };
    }
    agentId = fallback.id;
  }

  return { ok: true, agentId };
}
