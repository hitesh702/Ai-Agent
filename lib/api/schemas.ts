import { z } from "zod";
import { AgentLanguage, AppointmentStatus, LeadStatus } from "@prisma/client";
import { CAMPAIGN_DEFAULTS } from "@/lib/campaigns/rules";
import { loginPasswordSchema, passwordSchema } from "@/lib/auth/password";

export const registerBodySchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100),
  email: z.string().trim().max(254).email("Enter a valid email"),
  password: passwordSchema,
  businessName: z
    .string()
    .trim()
    .min(2, "Business name must be at least 2 characters")
    .max(120),
  acceptTerms: z.boolean().optional(),
  acceptPrivacy: z.boolean().optional(),
  marketingConsent: z.boolean().optional(),
});

export const loginBodySchema = z.object({
  email: z.string().trim().max(254).email("Enter a valid email"),
  password: loginPasswordSchema,
});
export const forgotPasswordBodySchema = z.object({
  email: z.string().trim().max(254).email("Enter a valid email"),
});

export const resetPasswordBodySchema = z
  .object({
    token: z.string().regex(/^[a-fA-F0-9]{64}$/, "Invalid or expired reset link"),
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((value) => value.password === value.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

/** Database IDs (cuid). Rejects anything else before it reaches a query. */
export const idSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "Invalid id");

const text = (max: number) => z.string().trim().max(max);

export const phoneSchema = z
  .string()
  .trim()
  .min(10)
  .max(20)
  .regex(/^\+?[0-9\s\-().]+$/, "Enter a valid phone number");

const isoDateString = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), "Invalid date");

export const businessUpdateSchema = z.object({
  name: text(120).min(2).optional(),
  description: text(2000).optional().nullable(),
  phone: text(30).optional().nullable(),
  website: text(300).optional().nullable(),
  address: text(500).optional().nullable(),
});

export const knowledgeCreateSchema = z.object({
  category: text(60).min(1),
  title: text(200).min(1),
  content: text(20_000).min(1),
  active: z.boolean().optional().default(true),
});

export const knowledgeUpdateSchema = z.object({
  category: text(60).min(1).optional(),
  title: text(200).min(1).optional(),
  content: text(20_000).min(1).optional(),
  active: z.boolean().optional(),
});

export const agentCreateSchema = z.object({
  name: text(100).min(2),
  language: z.nativeEnum(AgentLanguage).optional().default("HINGLISH"),
  voice: text(100).optional().nullable(),
  systemPrompt: text(10_000).optional().nullable(),
  objective: text(2000).optional().nullable(),
  active: z.boolean().optional().default(true),
});

export const agentUpdateSchema = agentCreateSchema.partial();

export const leadCreateSchema = z.object({
  name: text(120).min(2),
  phone: phoneSchema,
  email: text(254).email().optional().nullable(),
  source: text(100).optional().nullable(),
  notes: text(5000).optional().nullable(),
  status: z.nativeEnum(LeadStatus).optional(),
  company: text(200).optional().nullable(),
  assignedTo: text(120).optional().nullable(),
  followUpAt: isoDateString.optional().nullable(),
  followUpNote: text(2000).optional().nullable(),
  followUpReminder: z.boolean().optional(),
});

export const leadUpdateSchema = leadCreateSchema.partial().extend({
  consentStatus: z.enum(["GRANTED", "DENIED", "WITHDRAWN"]).optional(),
  consentVersion: z.string().trim().min(1).max(40).optional(),
  consentSource: z.string().trim().min(1).max(80).optional(),
});

export const startCallSchema = z.object({
  agentId: idSchema,
  leadId: idSchema,
});

/** Booking goes through the slot rules in lib/appointments/booking.ts. */
export { bookAppointmentSchema as appointmentCreateSchema } from "@/lib/appointments/booking";

export const appointmentStatusUpdateSchema = z.object({
  status: z.nativeEnum(AppointmentStatus, { message: "Choose a valid appointment status" }),
});

export const appointmentAvailabilityQuerySchema = z.object({
  date: z.string().trim().min(1, "date is required (YYYY-MM-DD)"),
  preference: z.string().trim().max(20).optional(),
  appointmentType: z.string().trim().max(40).optional(),
});

const hhmm = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour) time");

const retryMinutes = (label: string) =>
  z.coerce
    .number()
    .int()
    .min(15, `${label} must be at least 15 minutes`)
    .max(10080, `${label} cannot exceed 7 days`);

export const campaignConfigSchema = z.object({
  name: z.string().trim().min(2, "Campaign name is required").max(120),
  agentId: z.string().min(1, "Select an agent").regex(/^[A-Za-z0-9_-]{1,64}$/, "Invalid agent"),
  callingDays: z
    .array(z.coerce.number().int().min(1).max(7))
    .min(1, "Select at least one calling day")
    .transform((days) => [...new Set(days)].sort().join(",")),
  callingWindowStart: hhmm,
  callingWindowEnd: hhmm,
  maxAttempts: z.coerce
    .number()
    .int()
    .min(1, "Maximum attempts must be at least 1")
    .max(10, "Maximum attempts cannot exceed 10"),
  busyRetryMinutes: retryMinutes("Busy retry delay"),
  retryDelayMinutes: retryMinutes("No-answer retry delay"),
  failedRetryMinutes: retryMinutes("Failed-call retry delay"),
  retryOnVoicemail: z.boolean(),
  createFollowUps: z.boolean(),
});

const d = CAMPAIGN_DEFAULTS;
const shape = campaignConfigSchema.shape;

export const campaignCreateSchema = campaignConfigSchema.extend({
  leadIds: z.array(idSchema).max(10_000).optional().default([]),
  callingDays: shape.callingDays.prefault([...d.callingDays]),
  callingWindowStart: hhmm.default(d.callingWindowStart),
  callingWindowEnd: hhmm.default(d.callingWindowEnd),
  maxAttempts: shape.maxAttempts.default(d.maxAttempts),
  busyRetryMinutes: shape.busyRetryMinutes.default(d.busyRetryMinutes),
  retryDelayMinutes: shape.retryDelayMinutes.default(d.retryDelayMinutes),
  failedRetryMinutes: shape.failedRetryMinutes.default(d.failedRetryMinutes),
  retryOnVoicemail: z.boolean().default(d.retryOnVoicemail),
  createFollowUps: z.boolean().default(d.createFollowUps),
});

export const campaignStartSchema = z.object({
  confirm: z.literal(true, { message: "Confirm before starting the campaign" }),
});

export const webhookEnvelopeSchema = z
  .object({
    message: z
      .object({
        type: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();
