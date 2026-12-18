import mongoose, { Schema } from "mongoose";
import { createId } from "./ids";
import type {
  Agent,
  Appointment,
  BillingUsage,
  Business,
  BusinessKnowledge,
  Call,
  CallResult,
  Campaign,
  CampaignLead,
  FollowUp,
  Lead,
  OptOutRequest,
  PhoneSuppression,
  PrivacyAuditEvent,
  RecordingDeletion,
  RateLimit,
  RazorpayWebhookEvent,
  Subscription,
  User,
} from "./types";

// Prisma allowed correcting createdAt. Mongoose otherwise locks timestamp fields.
mongoose.set("timestamps.createdAt.immutable", false);

function stringId() {
  return { type: String, default: createId } as const;
}

function documentSchema(definition: object, options?: object) {
  // An explicit document type makes Mongoose infer the whole schema definition
  // and exhausts the TypeScript heap. The model helpers below carry the
  // document types the rest of the app uses.
  return new Schema(definition as never, options as never);
}

const userSchema = documentSchema(
  {
    _id: stringId(),
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    passwordHash: { type: String, default: null },
    authProviderId: { type: String, default: null },
    
    passwordResetTokenHash: {
  type: String,
  default: null,
  index: true,
},
passwordResetExpiresAt: {
  type: Date,
  default: null,
},
    sessionVersion: { type: Number, default: 0 },
    termsAcceptedVersion: { type: String, default: null },
    privacyAcceptedVersion: { type: String, default: null },
    legalAcceptedAt: { type: Date, default: null },
    marketingConsentAt: { type: Date, default: null },
    emailVerifiedAt: { type: Date, default: null },
    emailVerificationTokenHash: { type: String, default: null },
    emailVerificationExpiresAt: { type: Date, default: null },
  },
  { collection: "users", timestamps: true },
);

const businessSchema = documentSchema(
  {
    _id: stringId(),
    ownerId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    description: { type: String, default: null },
    phone: { type: String, default: null },
    website: { type: String, default: null },
    address: { type: String, default: null },
    timezone: { type: String, default: "Asia/Kolkata" },
    callingEnabled: { type: Boolean, default: true },
    followUpCallingEnabled: { type: Boolean, default: true },
    callingWindowStart: { type: String, default: "09:00" },
    callingWindowEnd: { type: String, default: "20:00" },
    callingDays: { type: String, default: "1,2,3,4,5,6" },
    maxFollowUpAttempts: { type: Number, default: 3 },
    callQueueLockedUntil: { type: Date, default: null },
    recordingEnabled: { type: Boolean, default: false },
    recordingDisclosureEnabled: { type: Boolean, default: true },
    recordingDisclosureText: { type: String, default: null },
    aiDisclosureEnabled: { type: Boolean, default: true },
    aiDisclosureText: { type: String, default: null },
    privacyContactEmail: { type: String, default: null },
  },
  { collection: "businesses", timestamps: true },
);

const businessKnowledgeSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true, index: true },
    category: { type: String, required: true },
    title: { type: String, required: true },
    content: { type: String, required: true },
    active: { type: Boolean, default: true },
  },
  { collection: "business_knowledge", timestamps: true },
);
businessKnowledgeSchema.index({ businessId: 1, category: 1 });
businessKnowledgeSchema.index({ businessId: 1, active: 1 });

const agentSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    language: { type: String, default: "HINGLISH" },
    voice: { type: String, default: null },
    systemPrompt: { type: String, default: null },
    objective: { type: String, default: null },
    active: { type: Boolean, default: true },
  },
  { collection: "agents", timestamps: true },
);
agentSchema.index({ businessId: 1, active: 1 });

const leadSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    phone: { type: String, required: true },
    email: { type: String, default: null },
    status: { type: String, default: "NEW" },
    source: { type: String, default: null },
    notes: { type: String, default: null },
    company: { type: String, default: null },
    assignedTo: { type: String, default: null },
    followUpRequired: { type: Boolean, default: false },
    followUpAt: { type: Date, default: null },
    followUpNote: { type: String, default: null },
    followUpReminder: { type: Boolean, default: false },
    doNotCall: { type: Boolean, default: false },
    optedOutAt: { type: Date, default: null },
    optOutReason: { type: String, default: null },
    consentStatus: { type: String, default: "UNKNOWN" },
    consentSource: { type: String, default: null },
    consentAt: { type: Date, default: null },
    consentVersion: { type: String, default: null },
  },
  { collection: "leads", timestamps: true },
);
leadSchema.index({ businessId: 1, status: 1 });
leadSchema.index({ businessId: 1, phone: 1 });
leadSchema.index({ businessId: 1, createdAt: 1 });
leadSchema.index({ businessId: 1, doNotCall: 1 });

const callSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true, index: true },
    leadId: { type: String, required: true, index: true },
    agentId: { type: String, required: true, index: true },
    provider: { type: String, default: "vapi" },
    providerCallId: { type: String, default: null },
    status: { type: String, default: "QUEUED" },
    duration: { type: Number, default: null },
    recordingUrl: { type: String, default: null },
    transcript: { type: String, default: null },
    summary: { type: String, default: null },
    errorMessage: { type: String, default: null },
    endedReason: { type: String, default: null },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    sourceFollowUpId: { type: String, default: null, index: true },
    campaignLeadId: { type: String, default: null, index: true },
  },
  { collection: "calls", timestamps: { createdAt: true, updatedAt: false } },
);
callSchema.index(
  { provider: 1, providerCallId: 1 },
  { unique: true, partialFilterExpression: { providerCallId: { $type: "string" } } },
);
callSchema.index({ businessId: 1, status: 1 });
callSchema.index({ businessId: 1, createdAt: 1 });

const callResultSchema = documentSchema(
  {
    _id: stringId(),
    callId: { type: String, required: true, unique: true },
    interest: { type: String, default: null },
    requirement: { type: String, default: null },
    followUpRequired: { type: Boolean, default: false },
    followUpDate: { type: Date, default: null },
    customerSentiment: { type: String, default: null },
    summary: { type: String, default: null },
    customerName: { type: String, default: null },
    course: { type: String, default: null },
    objections: { type: Schema.Types.Mixed, default: null },
    summaryStatus: { type: String, default: null },
    summaryUpdatedAt: { type: Date, default: null },
  },
  { collection: "call_results", timestamps: { createdAt: true, updatedAt: false } },
);

const appointmentSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true, index: true },
    leadId: { type: String, required: true, index: true },
    callId: { type: String, default: null, index: true },
    agentId: { type: String, default: null, index: true },
    date: { type: Date, required: true },
    time: { type: String, default: null },
    endAt: { type: Date, default: null },
    type: { type: String, default: null },
    status: { type: String, default: "SCHEDULED" },
    notes: { type: String, default: null },
    // Omit inactive slots so the sparse unique index only reserves active bookings.
    slotKey: { type: String, unique: true, sparse: true },
  },
  { collection: "appointments", timestamps: true },
);
appointmentSchema.index({ businessId: 1, date: 1 });

const campaignSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true, index: true },
    agentId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    status: { type: String, default: "DRAFT" },
    startTime: { type: Date, default: null },
    endTime: { type: Date, default: null },
    callingDays: { type: String, default: "1,2,3,4,5,6" },
    callingWindowStart: { type: String, default: "09:00" },
    callingWindowEnd: { type: String, default: "20:00" },
    maxAttempts: { type: Number, default: 3 },
    retryDelayMinutes: { type: Number, default: 60 },
    busyRetryMinutes: { type: Number, default: 30 },
    failedRetryMinutes: { type: Number, default: 30 },
    retryOnVoicemail: { type: Boolean, default: true },
    createFollowUps: { type: Boolean, default: true },
    failureReason: { type: String, default: null },
  },
  { collection: "campaigns", timestamps: true },
);
campaignSchema.index({ businessId: 1, status: 1 });
campaignSchema.index({ status: 1 });

const campaignLeadSchema = documentSchema(
  {
    _id: stringId(),
    campaignId: { type: String, required: true, index: true },
    leadId: { type: String, required: true, index: true },
    status: { type: String, default: "PENDING" },
    attempts: { type: Number, default: 0 },
    lastAttemptAt: { type: Date, default: null },
    nextAttemptAt: { type: Date, default: null },
    lastOutcome: { type: String, default: null },
  },
  { collection: "campaign_leads", timestamps: false },
);
campaignLeadSchema.index({ campaignId: 1, leadId: 1 }, { unique: true });
campaignLeadSchema.index({ campaignId: 1, status: 1 });

const followUpSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true },
    leadId: { type: String, required: true, index: true },
    agentId: { type: String, default: null },
    callId: { type: String, default: null, index: true },
    scheduledAt: { type: Date, required: true },
    status: { type: String, default: "PENDING" },
    reason: { type: String, default: null },
    skipReason: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    lastAttemptAt: { type: Date, default: null },
    nextAttemptAt: { type: Date, default: null },
  },
  { collection: "follow_ups", timestamps: true },
);
followUpSchema.index({ businessId: 1, status: 1, scheduledAt: 1 });
followUpSchema.index({ leadId: 1, status: 1 });
followUpSchema.index({ scheduledAt: 1, status: 1 });

const subscriptionSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true, index: true },
    plan: { type: String, required: true },
    status: {
  type: String,
  enum: ["TRIALING", "PENDING", "ACTIVE", "PAST_DUE", "CANCELLED"],
  default: "TRIALING",
},
    providerCustomerId: { type: String, default: null, index: true },
    providerSubscriptionId: { type: String, default: null },
    paymentEnvironment: { type: String, default: "test" },
    currentPeriodStart: { type: Date, default: null },
    currentPeriodEnd: { type: Date, default: null },
    cancelAtCycleEnd: { type: Boolean, default: false },
    cancellationStatus: { type: String, default: null },
    cancellationRequestedAt: { type: Date, default: null },
    cancellationEffectiveAt: { type: Date, default: null },
  },
  { collection: "subscriptions", timestamps: true },
);
subscriptionSchema.index({ businessId: 1, status: 1 });

const razorpayWebhookEventSchema = documentSchema(
  {
    _id: { type: String, required: true },
    event: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    status: {
      type: String,
      enum: ["PENDING", "PROCESSING", "PROCESSED", "FAILED"],
      default: "PENDING",
      required: true,
    },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: null },
    processedAt: { type: Date, default: null },
    lockedUntil: { type: Date, default: null },
    receivedAt: { type: Date, default: Date.now },
  },
  { collection: "razorpay_webhook_events", timestamps: true },
);

razorpayWebhookEventSchema.index({ status: 1, receivedAt: 1 });

const billingUsageSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true, index: true },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    minutesUsed: { type: Number, default: 0 },
    leadsUsed: { type: Number, default: 0 },
    callsUsed: { type: Number, default: 0 },
  },
  { collection: "billing_usages", timestamps: true },
);
billingUsageSchema.index({ businessId: 1, periodStart: 1, periodEnd: 1 }, { unique: true });

const rateLimitSchema = documentSchema(
  {
    _id: { type: String, required: true },
    count: { type: Number, default: 0 },
    resetAt: { type: Date, required: true, index: true },
  },
  { collection: "rate_limits", timestamps: false },
);

const privacyAuditEventSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true },
    actorUserId: { type: String, default: null },
    event: { type: String, required: true },
    resourceType: { type: String, default: null },
    resourceId: { type: String, default: null },
  },
  { collection: "privacy_audit_events", timestamps: { createdAt: true, updatedAt: false } },
);
privacyAuditEventSchema.index({ businessId: 1, createdAt: 1 });
privacyAuditEventSchema.index({ createdAt: 1 });

const optOutRequestSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true },
    leadId: { type: String, required: true },
    source: { type: String, required: true },
    actorUserId: { type: String, default: null },
    status: { type: String, required: true },
    requestedAt: { type: Date, required: true },
    appliedAt: { type: Date, default: null },
    auditEventId: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    lastErrorAt: { type: Date, default: null },
  },
  { collection: "opt_out_requests", timestamps: false },
);
optOutRequestSchema.index(
  { businessId: 1, leadId: 1 },
  { unique: true, partialFilterExpression: { status: "PENDING" }, name: "opt_out_one_pending_per_lead" },
);
optOutRequestSchema.index({ businessId: 1, status: 1, requestedAt: 1 });
optOutRequestSchema.index({ status: 1, requestedAt: 1 });

const phoneSuppressionSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true },
    leadId: { type: String, required: true },
    keyVersion: { type: Number, required: true },
    phoneHmac: { type: String, required: true },
    createdAt: { type: Date, required: true },
  },
  { collection: "phone_suppressions", timestamps: false },
);
phoneSuppressionSchema.index(
  { businessId: 1, keyVersion: 1, phoneHmac: 1 },
  { unique: true, name: "phone_suppression_business_key" },
);
phoneSuppressionSchema.index({ businessId: 1, createdAt: 1 });

const recordingDeletionSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true },
    callId: { type: String, required: true },
    providerCallId: { type: String, default: null },
    actorUserId: { type: String, default: null },
    status: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, required: true },
    lockedUntil: { type: Date, default: null },
    lastError: { type: String, default: null },
    requestedAt: { type: Date, required: true },
    acceptedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { collection: "recording_deletions", timestamps: false },
);
recordingDeletionSchema.index(
  { businessId: 1, callId: 1 },
  { unique: true, name: "recording_deletion_one_per_call" },
);
recordingDeletionSchema.index({ status: 1, nextAttemptAt: 1 });

function model<T>(name: string, schema: Schema): mongoose.Model<T> {
  const existing = mongoose.models[name] as mongoose.Model<T> | undefined;
  if (existing) return existing;
  return mongoose.model(name, schema) as unknown as mongoose.Model<T>;
}

export const UserModel = model<User>("User", userSchema);
export const BusinessModel = model<Business>("Business", businessSchema);
export const BusinessKnowledgeModel = model<BusinessKnowledge>("BusinessKnowledge", businessKnowledgeSchema);
export const AgentModel = model<Agent>("Agent", agentSchema);
export const LeadModel = model<Lead>("Lead", leadSchema);
export const CallModel = model<Call>("Call", callSchema);
export const CallResultModel = model<CallResult>("CallResult", callResultSchema);
export const AppointmentModel = model<Appointment>("Appointment", appointmentSchema);
export const CampaignModel = model<Campaign>("Campaign", campaignSchema);
export const CampaignLeadModel = model<CampaignLead>("CampaignLead", campaignLeadSchema);
export const FollowUpModel = model<FollowUp>("FollowUp", followUpSchema);
export const SubscriptionModel = model<Subscription>("Subscription", subscriptionSchema);
export const RazorpayWebhookEventModel = model<RazorpayWebhookEvent>("RazorpayWebhookEvent", razorpayWebhookEventSchema);
export const BillingUsageModel = model<BillingUsage>("BillingUsage", billingUsageSchema);
export const RateLimitModel = model<RateLimit>("RateLimit", rateLimitSchema);
export const PrivacyAuditEventModel = model<PrivacyAuditEvent>("PrivacyAuditEvent", privacyAuditEventSchema);
export const OptOutRequestModel = model<OptOutRequest>("OptOutRequest", optOutRequestSchema);
export const PhoneSuppressionModel = model<PhoneSuppression>("PhoneSuppression", phoneSuppressionSchema);
export const RecordingDeletionModel = model<RecordingDeletion>("RecordingDeletion", recordingDeletionSchema);

const refundRequestSchema = documentSchema(
  {
    _id: stringId(),
    businessId: { type: String, required: true },
    actorUserId: { type: String, required: true },
    providerPaymentId: { type: String, required: true },
    providerSubscriptionId: { type: String, default: null },
    reason: { type: String, required: true },
    status: { type: String, required: true },
    amountPaise: { type: Number, required: true },
    currency: { type: String, required: true },
    providerRefundId: { type: String, default: null },
    updatedAt: { type: Date, required: true },
  },
  { collection: "refund_requests", timestamps: { createdAt: true, updatedAt: false } },
);
refundRequestSchema.index(
  { businessId: 1, providerPaymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["PENDING", "APPROVED", "PROCESSING"] } },
    name: "refund_one_open_payment",
  },
);
export const RefundRequestModel = model<{
  businessId: string;
  actorUserId: string;
  providerPaymentId: string;
  providerSubscriptionId: string | null;
  reason: string;
  status: string;
  amountPaise: number;
  currency: string;
  providerRefundId: string | null;
  updatedAt: Date;
}>("RefundRequest", refundRequestSchema);

type MongoModel = mongoose.Model<Record<string, unknown>>;

export const MODEL_MAP = {
  user: UserModel,
  business: BusinessModel,
  businessKnowledge: BusinessKnowledgeModel,
  agent: AgentModel,
  lead: LeadModel,
  call: CallModel,
  callResult: CallResultModel,
  appointment: AppointmentModel,
  campaign: CampaignModel,
  campaignLead: CampaignLeadModel,
  followUp: FollowUpModel,
  subscription: SubscriptionModel,
  razorpayWebhookEvent: RazorpayWebhookEventModel,
  billingUsage: BillingUsageModel,
  rateLimit: RateLimitModel,
  privacyAuditEvent: PrivacyAuditEventModel,
  optOutRequest: OptOutRequestModel,
  phoneSuppression: PhoneSuppressionModel,
  recordingDeletion: RecordingDeletionModel,
} as unknown as Record<
  | "user"
  | "business"
  | "businessKnowledge"
  | "agent"
  | "lead"
  | "call"
  | "callResult"
  | "appointment"
  | "campaign"
  | "campaignLead"
  | "followUp"
  | "subscription"
  | "razorpayWebhookEvent"
  | "billingUsage"
  | "rateLimit"
  | "privacyAuditEvent"
  | "optOutRequest"
  | "phoneSuppression"
  | "recordingDeletion",
  MongoModel
>;

export type ModelName = keyof typeof MODEL_MAP;
