export const AgentLanguage = {
  HINGLISH: "HINGLISH",
  HINDI: "HINDI",
  ENGLISH: "ENGLISH",
} as const;
export type AgentLanguage = (typeof AgentLanguage)[keyof typeof AgentLanguage];

export const LeadStatus = {
  NEW: "NEW",
  CALLING: "CALLING",
  COMPLETED: "COMPLETED",
  INTERESTED: "INTERESTED",
  NOT_INTERESTED: "NOT_INTERESTED",
  FOLLOW_UP: "FOLLOW_UP",
  NO_RESPONSE: "NO_RESPONSE",
  CONVERTED: "CONVERTED",
} as const;
export type LeadStatus = (typeof LeadStatus)[keyof typeof LeadStatus];

export const CallStatus = {
  QUEUED: "QUEUED",
  RINGING: "RINGING",
  IN_PROGRESS: "IN_PROGRESS",
  ENDED: "ENDED",
  FAILED: "FAILED",
} as const;
export type CallStatus = (typeof CallStatus)[keyof typeof CallStatus];

export const AppointmentStatus = {
  SCHEDULED: "SCHEDULED",
  CONFIRMED: "CONFIRMED",
  COMPLETED: "COMPLETED",
  CANCELLED: "CANCELLED",
  NO_SHOW: "NO_SHOW",
} as const;
export type AppointmentStatus = (typeof AppointmentStatus)[keyof typeof AppointmentStatus];

export const CampaignStatus = {
  DRAFT: "DRAFT",
  READY: "READY",
  RUNNING: "RUNNING",
  PAUSED: "PAUSED",
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
} as const;
export type CampaignStatus = (typeof CampaignStatus)[keyof typeof CampaignStatus];

export const CampaignLeadStatus = {
  PENDING: "PENDING",
  CALLING: "CALLING",
  COMPLETED: "COMPLETED",
  SKIPPED: "SKIPPED",
  FAILED: "FAILED",
} as const;
export type CampaignLeadStatus = (typeof CampaignLeadStatus)[keyof typeof CampaignLeadStatus];

export const FollowUpStatus = {
  PENDING: "PENDING",
  READY: "READY",
  QUEUED: "QUEUED",
  COMPLETED: "COMPLETED",
  CANCELLED: "CANCELLED",
  SKIPPED: "SKIPPED",
  FAILED: "FAILED",
} as const;
export type FollowUpStatus = (typeof FollowUpStatus)[keyof typeof FollowUpStatus];

export const SubscriptionStatus = {
  TRIALING: "TRIALING",
  PENDING: "PENDING",
  ACTIVE: "ACTIVE",
  PAST_DUE: "PAST_DUE",
  CANCELLED: "CANCELLED",
} as const;
export type SubscriptionStatus = (typeof SubscriptionStatus)[keyof typeof SubscriptionStatus];

export const ConsentStatus = {
  UNKNOWN: "UNKNOWN",
  GRANTED: "GRANTED",
  DENIED: "DENIED",
  WITHDRAWN: "WITHDRAWN",
} as const;
export type ConsentStatus = (typeof ConsentStatus)[keyof typeof ConsentStatus];

export const CallSummaryStatus = {
  PENDING: "PENDING",
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
  SKIPPED: "SKIPPED",
} as const;
export type CallSummaryStatus = (typeof CallSummaryStatus)[keyof typeof CallSummaryStatus];
