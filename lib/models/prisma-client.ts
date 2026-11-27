export {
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

export type {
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
  PrivacyAuditEvent,
  RateLimit,
  Subscription,
  User,
} from "./types";

export class PrismaClientKnownRequestError extends Error {
  code: string;
  clientVersion: string;
  meta?: Record<string, unknown>;

  constructor(
    message: string,
    options: { code: string; clientVersion: string; meta?: Record<string, unknown> },
  ) {
    super(message);
    this.name = "PrismaClientKnownRequestError";
    this.code = options.code;
    this.clientVersion = options.clientVersion;
    this.meta = options.meta;
  }
}

type WhereInput = Record<string, unknown>;

export const Prisma = {
  PrismaClientKnownRequestError,
  DbNull: Symbol.for("Prisma.DbNull"),
  JsonNull: Symbol.for("Prisma.JsonNull"),
};

export namespace Prisma {
  export type TransactionClient = import("@/lib/db").MongoDbClient;
  export type AppointmentWhereInput = WhereInput;
  export type AppointmentInclude = Record<string, unknown>;
  export type CallWhereInput = WhereInput;
  export type CallResultWhereInput = WhereInput;
  export type AppointmentGetPayload<_T = unknown> = import("./types").Appointment & {
    lead: Pick<import("./types").Lead, "id" | "name" | "phone" | "email">;
  };
}
