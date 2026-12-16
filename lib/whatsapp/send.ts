import { createId } from "@/lib/models/ids";
import { prisma } from "@/lib/db";
import { phoneIdentityIsSuppressed } from "@/lib/privacy/phone-identity";
import { hasBlockingSuppression } from "@/lib/privacy/opt-out-request";
import { readWhatsAppConfig, type WhatsAppTemplate } from "@/lib/whatsapp/config";
import { ensureWhatsAppIndexes, WhatsAppConsentModel, WhatsAppMessageModel } from "@/lib/whatsapp/store";

const HOURLY_LIMIT = 30;
const GRAPH_HOST = "https://graph.facebook.com";

function graphRecipient(phone: string): string | null {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
}

export type WhatsAppSendResult = {
  delivered: boolean;
  reason: "disabled" | "not_configured" | "no_consent" | "opted_out" | "rate_limited" | "duplicate" | "failed" | "sent";
};

type SendInput = {
  businessId: string;
  leadId: string;
  template: WhatsAppTemplate;
  idempotencyKey: string;
  to: string;
  fetchImpl?: typeof fetch;
};

/**
 * Official WhatsApp Cloud API template send.
 * Disabled configuration returns before any network call.
 */
export async function sendWhatsAppTemplate(input: SendInput): Promise<WhatsAppSendResult> {
  const config = readWhatsAppConfig();
  if (!config.enabled) return { delivered: false, reason: config.reason };
  const recipient = graphRecipient(input.to);
  if (!recipient) return { delivered: false, reason: "failed" };
  await ensureWhatsAppIndexes();
  const consent = await WhatsAppConsentModel.findOne({
    businessId: input.businessId,
    leadId: input.leadId,
    status: "GRANTED",
  }).lean();
  if (!consent) return { delivered: false, reason: "no_consent" };
  const lead = await prisma.lead.findFirst({
    where: { id: input.leadId, businessId: input.businessId },
    select: { doNotCall: true, phone: true },
  });
  const leadRecipient = lead ? graphRecipient(lead.phone) : null;
  if (!lead || !leadRecipient || leadRecipient !== recipient) {
    return { delivered: false, reason: "failed" };
  }
  if (
    lead.doNotCall ||
    (await hasBlockingSuppression(input.businessId, input.leadId)) ||
    (await phoneIdentityIsSuppressed(input.businessId, lead.phone))
  ) {
    return { delivered: false, reason: "opted_out" };
  }
  const existing = await WhatsAppMessageModel.findOne({
    businessId: input.businessId,
    idempotencyKey: input.idempotencyKey,
  }).lean();
  if (existing) return { delivered: existing.status === "SENT", reason: "duplicate" };
  const since = new Date(Date.now() - 60 * 60 * 1000);
  const recent = await WhatsAppMessageModel.countDocuments({
    businessId: input.businessId,
    updatedAt: { $gte: since },
  });
  if (recent >= HOURLY_LIMIT) return { delivered: false, reason: "rate_limited" };

  const rowId = createId();
  try {
    await WhatsAppMessageModel.create({
      _id: rowId,
      businessId: input.businessId,
      leadId: input.leadId,
      template: input.template,
      idempotencyKey: input.idempotencyKey,
      status: "SENDING",
      attempts: 1,
      updatedAt: new Date(),
    });
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? (error as { code?: unknown }).code : null;
    if (code === 11000) return { delivered: false, reason: "duplicate" };
    throw error;
  }

  const url = `${GRAPH_HOST}/v21.0/${config.phoneNumberId}/messages`;
  try {
    const response = await (input.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: recipient,
        type: "template",
        template: { name: config.templates[input.template], language: { code: "en" } },
      }),
    });
    if (!response.ok) {
      await WhatsAppMessageModel.updateOne(
        { _id: rowId, businessId: input.businessId },
        { $set: { status: "UNCERTAIN", nextAttemptAt: new Date(Date.now() + 60_000), updatedAt: new Date() } },
      );
      return { delivered: false, reason: "failed" };
    }
    const body = (await response.json().catch(() => null)) as { messages?: Array<{ id?: string }> } | null;
    await WhatsAppMessageModel.updateOne(
      { _id: rowId, businessId: input.businessId },
      {
        $set: {
          status: "SENT",
          providerMessageId: body?.messages?.[0]?.id ?? null,
          nextAttemptAt: null,
          updatedAt: new Date(),
        },
      },
    );
    return { delivered: true, reason: "sent" };
  } catch {
    await WhatsAppMessageModel.updateOne(
      { _id: rowId, businessId: input.businessId },
      { $set: { status: "UNCERTAIN", nextAttemptAt: new Date(Date.now() + 60_000), updatedAt: new Date() } },
    );
    return { delivered: false, reason: "failed" };
  }
}

export async function grantWhatsAppConsent(businessId: string, leadId: string) {
  await ensureWhatsAppIndexes();
  await WhatsAppConsentModel.updateOne(
    { businessId, leadId },
    { $set: { status: "GRANTED", updatedAt: new Date() }, $setOnInsert: { _id: createId(), businessId, leadId } },
    { upsert: true },
  );
}

export async function notifyAppointmentBooked(input: { businessId: string; leadId: string }) {
  const config = readWhatsAppConfig();
  if (!config.enabled) return { delivered: false, reason: config.reason } as WhatsAppSendResult;
  const lead = await prisma.lead.findFirst({
    where: { id: input.leadId, businessId: input.businessId },
    select: { phone: true },
  });
  if (!lead?.phone) return { delivered: false, reason: "failed" } as WhatsAppSendResult;
  return sendWhatsAppTemplate({
    businessId: input.businessId,
    leadId: input.leadId,
    template: "appointment",
    idempotencyKey: `appointment:${input.leadId}`,
    to: lead.phone,
  });
}

export async function notifyFollowUpCompleted(input: { businessId: string; leadId: string; followUpId: string }) {
  const config = readWhatsAppConfig();
  if (!config.enabled) return { delivered: false, reason: config.reason } as WhatsAppSendResult;
  const lead = await prisma.lead.findFirst({
    where: { id: input.leadId, businessId: input.businessId },
    select: { phone: true },
  });
  if (!lead?.phone) return { delivered: false, reason: "failed" } as WhatsAppSendResult;
  return sendWhatsAppTemplate({
    businessId: input.businessId,
    leadId: input.leadId,
    template: "followup",
    idempotencyKey: `followup:${input.followUpId}`,
    to: lead.phone,
  });
}
