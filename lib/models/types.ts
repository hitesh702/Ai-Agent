import type {
  AgentLanguage,
  AppointmentStatus,
  CallStatus,
  CallSummaryStatus,
  CampaignLeadStatus,
  CampaignStatus,
  ConsentStatus,
  FollowUpStatus,
  LeadStatus,
  SubscriptionStatus,
} from "./enums";

export type User = {
  id: string;
  name: string;
  email: string;
  passwordHash: string | null;
    passwordResetTokenHash: string | null;
  passwordResetExpiresAt: Date | null;
  authProviderId: string | null;
  sessionVersion: number;
  termsAcceptedVersion: string | null;
  privacyAcceptedVersion: string | null;
  legalAcceptedAt: Date | null;
  marketingConsentAt: Date | null;
  emailVerifiedAt: Date | null;
  emailVerificationTokenHash: string | null;
  emailVerificationExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type Business = {
  id: string;
  ownerId: string;
  name: string;
  description: string | null;
  phone: string | null;
  website: string | null;
  address: string | null;
  timezone: string;
  callingEnabled: boolean;
  followUpCallingEnabled: boolean;
  callingWindowStart: string;
  callingWindowEnd: string;
  callingDays: string;
  maxFollowUpAttempts: number;
  callQueueLockedUntil: Date | null;
  recordingEnabled: boolean;
  recordingDisclosureEnabled: boolean;
  recordingDisclosureText: string | null;
  aiDisclosureEnabled: boolean;
  aiDisclosureText: string | null;
  privacyContactEmail: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type BusinessKnowledge = {
  id: string;
  businessId: string;
  category: string;
  title: string;
  content: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type Agent = {
  id: string;
  businessId: string;
  name: string;
  language: AgentLanguage;
  voice: string | null;
  systemPrompt: string | null;
  objective: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type Lead = {
  id: string;
  businessId: string;
  name: string;
  phone: string;
  email: string | null;
  status: LeadStatus;
  source: string | null;
  notes: string | null;
  company: string | null;
  assignedTo: string | null;
  followUpRequired: boolean;
  followUpAt: Date | null;
  followUpNote: string | null;
  followUpReminder: boolean;
  doNotCall: boolean;
  optedOutAt: Date | null;
  optOutReason: string | null;
  consentStatus: ConsentStatus;
  consentSource: string | null;
  consentAt: Date | null;
  consentVersion: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type Call = {
  id: string;
  businessId: string;
  leadId: string;
  agentId: string;
  provider: string;
  providerCallId: string | null;
  status: CallStatus;
  duration: number | null;
  recordingUrl: string | null;
  transcript: string | null;
  summary: string | null;
  errorMessage: string | null;
  endedReason: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
  sourceFollowUpId: string | null;
  campaignLeadId: string | null;
};

export type CallResult = {
  id: string;
  callId: string;
  interest: string | null;
  requirement: string | null;
  followUpRequired: boolean;
  followUpDate: Date | null;
  customerSentiment: string | null;
  summary: string | null;
  customerName: string | null;
  course: string | null;
  objections: unknown;
  summaryStatus: CallSummaryStatus | null;
  summaryUpdatedAt: Date | null;
  createdAt: Date;
};

export type Appointment = {
  id: string;
  businessId: string;
  leadId: string;
  callId: string | null;
  agentId: string | null;
  date: Date;
  time: string | null;
  endAt: Date | null;
  type: string | null;
  status: AppointmentStatus;
  notes: string | null;
  slotKey: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type Campaign = {
  id: string;
  businessId: string;
  agentId: string;
  name: string;
  status: CampaignStatus;
  startTime: Date | null;
  endTime: Date | null;
  callingDays: string;
  callingWindowStart: string;
  callingWindowEnd: string;
  maxAttempts: number;
  retryDelayMinutes: number;
  busyRetryMinutes: number;
  failedRetryMinutes: number;
  retryOnVoicemail: boolean;
  createFollowUps: boolean;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type CampaignLead = {
  id: string;
  campaignId: string;
  leadId: string;
  status: CampaignLeadStatus;
  attempts: number;
  lastAttemptAt: Date | null;
  nextAttemptAt: Date | null;
  lastOutcome: string | null;
};

export type FollowUp = {
  id: string;
  businessId: string;
  leadId: string;
  agentId: string | null;
  callId: string | null;
  scheduledAt: Date;
  status: FollowUpStatus;
  reason: string | null;
  skipReason: string | null;
  attempts: number;
  lastAttemptAt: Date | null;
  nextAttemptAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type Subscription = {
  id: string;
  businessId: string;
  plan: string;
  status: SubscriptionStatus;
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
  paymentEnvironment: string;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtCycleEnd: boolean;
  cancellationStatus: string | null;
  cancellationRequestedAt: Date | null;
  cancellationEffectiveAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type BillingUsage = {
  id: string;
  businessId: string;
  periodStart: Date;
  periodEnd: Date;
  minutesUsed: number;
  leadsUsed: number;
  callsUsed: number;
  createdAt: Date;
  updatedAt: Date;
};

export type RateLimit = {
  key: string;
  count: number;
  resetAt: Date;
};

export type RecordingDeletionStatus = "REQUESTED" | "ACCEPTED" | "UNCERTAIN" | "FAILED" | "COMPLETED";

/** Identifier-only recording deletion. No URL, transcript, or customer details. */
export type RecordingDeletion = {
  id: string;
  businessId: string;
  callId: string;
  providerCallId: string | null;
  actorUserId: string | null;
  status: RecordingDeletionStatus;
  attempts: number;
  nextAttemptAt: Date;
  lockedUntil: Date | null;
  lastError: string | null;
  requestedAt: Date;
  /** Set only after a single-call provider delete returns HTTP 2xx. */
  acceptedAt: Date | null;
  completedAt: Date | null;
};

export type PhoneSuppression = {
  id: string;
  businessId: string;
  leadId: string;
  keyVersion: number;
  phoneHmac: string;
  createdAt: Date;
};

export type OptOutRequestStatus = "PENDING" | "APPLIED";

/** Identifier-only suppression. No name, phone number, or transcript. */
export type OptOutRequest = {
  id: string;
  businessId: string;
  leadId: string;
  source: string;
  actorUserId: string | null;
  status: OptOutRequestStatus;
  requestedAt: Date;
  appliedAt: Date | null;
  auditEventId: string | null;
  attempts: number;
  lastErrorAt: Date | null;
};

export type PrivacyAuditEvent = {
  id: string;
  businessId: string;
  actorUserId: string | null;
  event: string;
  resourceType: string | null;
  resourceId: string | null;
  createdAt: Date;
};

export type RazorpayWebhookEvent = {
  id: string;
  event: string;
  payload: Record<string, unknown>;
  status: "PENDING" | "PROCESSING" | "PROCESSED" | "FAILED";
  attempts: number;
  lastError: string | null;
  processedAt: Date | null;
  lockedUntil: Date | null;
  receivedAt: Date;
  createdAt: Date;
  updatedAt: Date;
};