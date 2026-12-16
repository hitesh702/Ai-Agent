import mongoose, { Schema } from "mongoose";

const consentSchema = new Schema(
  {
    _id: { type: String, required: true },
    businessId: { type: String, required: true },
    leadId: { type: String, required: true },
    status: { type: String, enum: ["GRANTED", "REVOKED"], required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: "whatsapp_consents", timestamps: false },
);
consentSchema.index({ businessId: 1, leadId: 1 }, { unique: true, name: "whatsapp_consent_lead" });

const messageSchema = new Schema(
  {
    _id: { type: String, required: true },
    businessId: { type: String, required: true },
    leadId: { type: String, required: true },
    template: { type: String, required: true },
    idempotencyKey: { type: String, required: true },
    providerMessageId: { type: String, default: null },
    status: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: null },
    updatedAt: { type: Date, required: true },
  },
  { collection: "whatsapp_messages", timestamps: false },
);
messageSchema.index(
  { businessId: 1, idempotencyKey: 1 },
  { unique: true, name: "whatsapp_message_once" },
);

export const WhatsAppConsentModel =
  mongoose.models.WhatsAppConsent || mongoose.model("WhatsAppConsent", consentSchema);
export const WhatsAppMessageModel =
  mongoose.models.WhatsAppMessage || mongoose.model("WhatsAppMessage", messageSchema);

let ready: Promise<void> | null = null;

export function ensureWhatsAppIndexes() {
  ready ??= Promise.all([WhatsAppConsentModel.init(), WhatsAppMessageModel.init()]).then(() => undefined);
  return ready;
}
