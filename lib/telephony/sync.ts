import {
  CallStatus,
  CallSummaryStatus,
  ConsentStatus,
  FollowUpStatus,
  LeadStatus,
  Prisma,
} from "@prisma/client";
import { after } from "next/server";
import { prisma } from "@/lib/db";
import { summarizeCompletedCall } from "@/lib/ai/summarize-call";
import type { ProviderCallSnapshot } from "@/lib/telephony/types";
import { scheduleFollowUpFromCallResult } from "@/lib/followups/create";
import { parseCallFollowUpTime } from "@/lib/followups/schedule";
import {
  completeFollowUpForCall,
  processDueFollowUps,
} from "@/lib/followups/process";
import { classifyCallOutcome, isConversationOutcome } from "@/lib/calling/outcome";
import {
  applyCampaignCallOutcome,
  processRunningCampaigns,
} from "@/lib/campaigns/queue";
import { settleCallMinute } from "@/lib/billing/capacity";
import { hasCallBillingEvent, recordCallBillingOnce } from "@/lib/billing/call-ledger";
import { decideStoredDuration, normalizeDurationSeconds } from "@/lib/billing/minutes";
import { getCallEvidence } from "@/lib/calling/call-evidence";
import { releaseDialLock } from "@/lib/calling/dial-lock";
import { isValidCallWebhookToken } from "@/lib/telephony/webhook-auth";
import { extractVapiCallFacts } from "@/lib/telephony/vapi-payload";
import { optOutLead } from "@/lib/privacy/opt-out";
import { describeError } from "@/lib/security/log";

function mapProviderStatus(status: string | undefined): CallStatus | null {
  switch (status) {
    case "queued":
      return CallStatus.QUEUED;
    case "ringing":
      return CallStatus.RINGING;
    case "in-progress":
    case "forwarding":
      return CallStatus.IN_PROGRESS;
    case "ended":
      return CallStatus.ENDED;
    case "failed":
    case "busy":
    case "no-answer":
    case "canceled":
      return CallStatus.FAILED;
    default:
      return null;
  }
}

async function leadAllowsStatusChange(leadId: string) {
  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    select: { doNotCall: true, consentStatus: true },
  });
  if (!lead || lead.doNotCall) return false;
  return lead.consentStatus !== ConsentStatus.DENIED && lead.consentStatus !== ConsentStatus.WITHDRAWN;
}

function mapLeadStatusFromInterest(interest?: string): LeadStatus | null {
  const value = (interest || "").toUpperCase().replaceAll("-", "_");
  if (value === "INTERESTED") return LeadStatus.INTERESTED;
  if (value === "NOT_INTERESTED" || value === "NOTINTERESTED") {
    return LeadStatus.NOT_INTERESTED;
  }
  if (value === "FOLLOW_UP" || value === "FOLLOWUP") return LeadStatus.FOLLOW_UP;
  if (value === "NO_RESPONSE" || value === "NORESPONSE") {
    return LeadStatus.NO_RESPONSE;
  }
  return null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

/** CallAI call id from call metadata or the transient assistant's metadata. */
function extractCallaiId(payload: Record<string, unknown>): string | undefined {
  const call = asRecord(payload.call) ?? payload;
  const message = asRecord(payload.message);
  const messageCall = asRecord(message?.call);
  const candidates = [
    asRecord(call.metadata)?.callaiCallId,
    asRecord(asRecord(call.assistant)?.metadata)?.callaiCallId,
    asRecord(messageCall?.metadata)?.callaiCallId,
    asRecord(asRecord(messageCall?.assistant)?.metadata)?.callaiCallId,
    asRecord(asRecord(message?.assistant)?.metadata)?.callaiCallId,
  ];
  return candidates.map(asString).find(Boolean);
}

/** A non-empty header wins. Metadata is used only when the header is absent. */
export function presentedCallWebhookToken(
  header: string | null,
  payload: Record<string, unknown>,
): string | null {
  const headerToken = header?.trim() ? header.trim() : null;
  return headerToken ?? callWebhookTokenFromPayload(payload);
}

export function callWebhookTokenFromPayload(payload: Record<string, unknown>): string | null {
  const call = asRecord(payload.call) ?? payload;
  const message = asRecord(payload.message);
  const messageCall = asRecord(message?.call);
  const candidates = [
    asRecord(call.metadata)?.callWebhookToken,
    asRecord(messageCall?.metadata)?.callWebhookToken,
    asRecord(asRecord(message?.assistant)?.metadata)?.callWebhookToken,
  ];
  return candidates.map(asString).find(Boolean) ?? null;
}

function extractVapiCallIds(payload: Record<string, unknown>) {
  const message = asRecord(payload.message);
  const root = message ?? payload;
  const callObj = asRecord(root.call) ?? asRecord(payload.call) ?? payload;
  return {
    providerCallId: asString(callObj.id) || asString(payload.id),
    callaiCallId: extractCallaiId(payload) || extractCallaiId(root),
  };
}

/** Summarize after the webhook response is sent, so a slow AI never delays the provider. */
function scheduleCallSummary(callId: string) {
  try {
    after(() => summarizeCompletedCall(callId));
  } catch {
    // after() only works inside a request (webhook / refresh), not in scripts or tests.
  }
}

export async function applyProviderSnapshot(input: {
  callaiCallId?: string;
  providerCallId?: string;
  providerName?: string;
  snapshot: ProviderCallSnapshot;
}) {
  const where: Prisma.CallWhereInput = input.callaiCallId
    ? { id: input.callaiCallId }
    : input.providerCallId
      ? {
          provider: input.providerName || "vapi",
          providerCallId: input.providerCallId,
        }
      : {};

  if (!Object.keys(where).length) return null;

  const existing = await prisma.call.findFirst({ where });
  if (!existing) return null;

  const mappedStatus = mapProviderStatus(input.snapshot.status);
  const alreadyTerminal = existing.status === CallStatus.ENDED || existing.status === CallStatus.FAILED;
  const status = mappedStatus && alreadyTerminal && mappedStatus !== CallStatus.ENDED && mappedStatus !== CallStatus.FAILED
    ? null
    : mappedStatus;
  const optOut = input.snapshot.optOut === true;
  const leadStatus = optOut
    ? LeadStatus.NOT_INTERESTED
    : mapLeadStatusFromInterest(input.snapshot.interest);
  const outcome =
    status && (status === CallStatus.FAILED || input.snapshot.endedReason)
      ? classifyCallOutcome({
          status,
          providerStatus: input.snapshot.status,
          endedReason: input.snapshot.endedReason,
          interest: input.snapshot.interest,
          optOut,
        })
      : null;

  const incomingDuration = typeof input.snapshot.durationSeconds === "number"
    ? normalizeDurationSeconds(input.snapshot.durationSeconds)
    : null;
  const terminalStatus = status === CallStatus.ENDED || status === CallStatus.FAILED;
  const considerBilling = incomingDuration != null && (terminalStatus || input.snapshot.billingFinal === true);
  const alreadyBilled = considerBilling ? await hasCallBillingEvent(existing.id) : true;
  const durationDecision = decideStoredDuration({
    alreadyBilled,
    billingFinal: input.snapshot.billingFinal,
    terminal: terminalStatus,
    incomingSeconds: incomingDuration,
  });
  let recordingUrl = input.snapshot.recordingUrl;
  if (recordingUrl) {
    const evidence = await getCallEvidence(existing.id);
    if (evidence && !evidence.recordingAuthorized) recordingUrl = undefined;
    const { recordingDeletionBlocksRestore } = await import("@/lib/privacy/recording-deletion");
    if (recordingUrl && await recordingDeletionBlocksRestore(existing.businessId, existing.id)) {
      recordingUrl = undefined;
    }
  }
  const startedAt = input.snapshot.startedAt
    ?? (status === CallStatus.IN_PROGRESS && !existing.startedAt ? new Date() : undefined);

  const updated = await prisma.call.update({
    where: { id: existing.id },
    data: {
      providerCallId: input.snapshot.providerCallId || existing.providerCallId,
      ...(status ? { status } : {}),
      ...(input.snapshot.transcript
        ? { transcript: input.snapshot.transcript }
        : {}),
      ...(input.snapshot.summary ? { summary: input.snapshot.summary } : {}),
      ...(recordingUrl ? { recordingUrl } : {}),
      ...(durationDecision.storeSeconds != null ? { duration: durationDecision.storeSeconds } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(terminalStatus
        ? {
            endedAt: input.snapshot.endedAt ?? existing.endedAt ?? new Date(),
            ...(input.snapshot.endedReason
              ? { endedReason: input.snapshot.endedReason }
              : {}),
            ...(input.snapshot.endedReason && status === CallStatus.FAILED
              ? { errorMessage: input.snapshot.endedReason }
              : {}),
          }
        : {}),
    },
  });

  if (durationDecision.lockBilling && durationDecision.storeSeconds != null) {
    await recordCallBillingOnce({
      businessId: existing.businessId,
      callId: existing.id,
      providerCallId: updated.providerCallId,
      durationSeconds: durationDecision.storeSeconds,
      status: updated.status,
      endedReason: updated.endedReason,
      startedAt: updated.startedAt,
      endedAt: updated.endedAt,
    });
  }

  if (status === CallStatus.ENDED || status === CallStatus.FAILED) {
    await settleCallMinute(existing.businessId, existing.id);
    try {
      await releaseDialLock(existing.leadId, existing.id);
    } catch (error) {
      console.error("[calls] dial lock release failed", describeError(error));
    }
  }

  let followUpAt: Date | null = null;
  if (input.snapshot.followUpDate) {
    const business = await prisma.business.findUnique({
      where: { id: existing.businessId },
      select: { timezone: true },
    });
    followUpAt = parseCallFollowUpTime({
      date: input.snapshot.followUpDate,
      time: input.snapshot.followUpTime,
      timeZone: business?.timezone || "Asia/Kolkata",
    });
    if (!followUpAt) {
      console.warn("[follow-up] ignoring unusable follow-up time from analysis", {
        callId: existing.id,
      });
    }
  }

  if (
    input.snapshot.interest ||
    input.snapshot.summary ||
    input.snapshot.requirement ||
    input.snapshot.customerSentiment ||
    typeof input.snapshot.followUpRequired === "boolean"
  ) {
    const current = await prisma.callResult.findUnique({
      where: { callId: existing.id },
      select: { summaryStatus: true },
    });
    const aiSummarySaved = current?.summaryStatus === CallSummaryStatus.COMPLETED;

    await prisma.callResult.upsert({
      where: { callId: existing.id },
      create: {
        callId: existing.id,
        interest: input.snapshot.interest,
        requirement: input.snapshot.requirement,
        followUpRequired: input.snapshot.followUpRequired ?? false,
        followUpDate: followUpAt,
        customerSentiment: input.snapshot.customerSentiment,
        summary: input.snapshot.summary || existing.summary,
      },
      update: {
        ...(aiSummarySaved
          ? {}
          : {
              ...(input.snapshot.interest
                ? { interest: input.snapshot.interest }
                : {}),
              ...(input.snapshot.requirement
                ? { requirement: input.snapshot.requirement }
                : {}),
              ...(typeof input.snapshot.followUpRequired === "boolean"
                ? { followUpRequired: input.snapshot.followUpRequired }
                : {}),
              ...(followUpAt ? { followUpDate: followUpAt } : {}),
              ...(input.snapshot.summary
                ? { summary: input.snapshot.summary }
                : {}),
            }),
        ...(input.snapshot.customerSentiment
          ? { customerSentiment: input.snapshot.customerSentiment }
          : {}),
      },
    });
  }

  if (optOut) {
    // Leave a CALLING campaign row for the outcome below. This does not
    // cancel a call the provider has already accepted.
    await optOutLead({
      businessId: existing.businessId,
      leadId: existing.leadId,
      source: "provider_webhook",
      reason: "Customer asked not to be called",
    }, { includeCallingCampaignLeads: false });
    console.info("[calls] opt-out recorded", {
      callId: existing.id,
      leadId: existing.leadId,
    });
  } else if (await leadAllowsStatusChange(existing.leadId)) {
    if (leadStatus) {
      await prisma.lead.update({
        where: { id: existing.leadId },
        data: { status: leadStatus },
      });
      if (leadStatus === LeadStatus.NOT_INTERESTED) {
        await prisma.followUp.updateMany({
          where: {
            leadId: existing.leadId,
            status: {
              in: [
                FollowUpStatus.PENDING,
                FollowUpStatus.READY,
                FollowUpStatus.QUEUED,
              ],
            },
          },
          data: {
            status: FollowUpStatus.CANCELLED,
            skipReason: "Lead opted out / refused further calls",
          },
        });
        await prisma.lead.update({
          where: { id: existing.leadId },
          data: { followUpRequired: false },
        });
      }
    } else if (status === CallStatus.ENDED) {
      const reached = !outcome || isConversationOutcome(outcome);
      await prisma.lead.update({
        where: { id: existing.leadId },
        data: { status: reached ? LeadStatus.COMPLETED : LeadStatus.NO_RESPONSE },
      });
    } else if (status === CallStatus.RINGING || status === CallStatus.IN_PROGRESS) {
      await prisma.lead.update({
        where: { id: existing.leadId },
        data: { status: LeadStatus.CALLING },
      });
    }
  }

  const terminal = outcome
    ? isConversationOutcome(outcome)
      ? "completed"
      : "failed"
    : status === CallStatus.ENDED
      ? "completed"
      : status === CallStatus.FAILED
        ? "failed"
        : null;

  if (terminal) {
    await completeFollowUpForCall({
      callId: existing.id,
      sourceFollowUpId: existing.sourceFollowUpId,
      terminal,
    });

    const campaignRules = existing.campaignLeadId
      ? await prisma.campaignLead.findUnique({
          where: { id: existing.campaignLeadId },
          select: { campaign: { select: { createFollowUps: true } } },
        })
      : null;

    if (existing.campaignLeadId && outcome) {
      try {
        await applyCampaignCallOutcome(existing.id, outcome);
      } catch (error) {
        console.error("[campaign] failed to apply call outcome", {
          callId: existing.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Create a new follow-up job only when analysis requested one (not for every failure)
    if (
      terminal === "completed" &&
      input.snapshot.followUpRequired === true &&
      !optOut &&
      campaignRules?.campaign.createFollowUps !== false
    ) {
      try {
        await scheduleFollowUpFromCallResult({
          businessId: existing.businessId,
          leadId: existing.leadId,
          agentId: existing.agentId,
          callId: existing.id,
          followUpRequired: true,
          followUpDate: followUpAt,
        });
      } catch (error) {
        console.error("[follow-up] failed to schedule from call result", {
          callId: existing.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (terminal === "completed") scheduleCallSummary(existing.id);

    // Free concurrency slot → process this business's due follow-ups and running campaigns
    try {
      await processDueFollowUps(new Date(), { businessId: existing.businessId });
    } catch (error) {
      console.error("[follow-up] processDue after call end failed", describeError(error));
    }
    try {
      await processRunningCampaigns({ businessId: existing.businessId });
    } catch (error) {
      console.error("[campaign] queue pass after call end failed", describeError(error));
    }
  }

  return updated;
}

/**
 * Entry point for provider webhooks. The request must carry the per-call token
 * CallAI gave Vapi for that call, so a webhook can only update the call it was issued for.
 * Unknown calls and bad tokens get the same answer, so call IDs cannot be probed.
 */
export async function applyVerifiedVapiWebhook(
  payload: Record<string, unknown>,
  token: string | null,
): Promise<"applied" | "unauthorized"> {
  const { callaiCallId, providerCallId } = extractVapiCallIds(payload);
  const presented = presentedCallWebhookToken(token, payload);
  const select = { id: true, providerCallId: true } as const;
  const call = callaiCallId
    ? await prisma.call.findUnique({ where: { id: callaiCallId }, select })
    : providerCallId
      ? await prisma.call.findFirst({ where: { provider: "vapi", providerCallId }, select })
      : null;

  const providerMismatch = Boolean(
    call?.providerCallId && providerCallId && call.providerCallId !== providerCallId,
  );
  if (!call || providerMismatch || !isValidCallWebhookToken(call.id, presented)) {
    console.warn("[webhook] rejected unauthenticated call webhook");
    return "unauthorized";
  }

  await applyVapiWebhookPayload(payload, { callaiCallId: call.id });
  return "applied";
}

/**
 * Map raw Vapi webhook payloads into a snapshot, then persist.
 * Trusted server-side use only (tests, verified webhooks): routes must use applyVerifiedVapiWebhook.
 */
export async function applyVapiWebhookPayload(
  payload: Record<string, unknown>,
  verified?: { callaiCallId: string },
) {
  const message = payload.message as Record<string, unknown> | undefined;
  const root = message ?? payload;
  const artifact = (root.artifact || payload.artifact) as
    | Record<string, unknown>
    | undefined;
  const analysis = (root.analysis || payload.analysis) as
    | Record<string, unknown>
    | undefined;
  const structured = analysis?.structuredData as Record<string, unknown> | undefined;
  const recording = artifact?.recording as Record<string, unknown> | undefined;

  const ids = extractVapiCallIds(payload);
  const facts = extractVapiCallFacts(payload);
  const providerCallId = ids.providerCallId || facts.providerCallId;
  const callaiCallId = verified?.callaiCallId ?? ids.callaiCallId;

  const snapshot: ProviderCallSnapshot = {
    providerCallId: providerCallId || "unknown",
    status: facts.status,
    transcript: asString(artifact?.transcript),
    summary: asString(analysis?.summary),
    recordingUrl: asString(recording?.url) || asString(recording?.stereoUrl),
    durationSeconds: facts.durationSeconds,
    startedAt: facts.startedAt,
    endedAt: facts.endedAt,
    billingFinal: facts.billingFinal,
    endedReason: facts.endedReason,
    interest: asString(structured?.interest),
    requirement: asString(structured?.requirement),
    followUpRequired:
      typeof structured?.followUpRequired === "boolean"
        ? structured.followUpRequired
        : undefined,
    followUpDate: asString(structured?.followUpDate),
    followUpTime: asString(structured?.followUpTime),
    customerSentiment: asString(structured?.customerSentiment),
    optOut: structured?.optOut === true ? true : undefined,
    raw: payload,
  };

  return applyProviderSnapshot({
    callaiCallId,
    providerCallId,
    providerName: "vapi",
    snapshot,
  });
}
