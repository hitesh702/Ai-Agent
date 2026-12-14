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

function nullSentinel(label: string) {
  return { toString: () => label };
}

export const Prisma = {
  PrismaClientKnownRequestError,
  DbNull: nullSentinel("Prisma.DbNull"),
  JsonNull: nullSentinel("Prisma.JsonNull"),
  AnyNull: nullSentinel("Prisma.AnyNull"),
};

// Values and types share the Prisma name, which requires a namespace merge.
// eslint-disable-next-line @typescript-eslint/no-namespace
export namespace Prisma {
  export type TransactionClient = import("@/lib/db").MongoDbClient;
  export type AppointmentWhereInput = WhereInput;
  export type AppointmentInclude = Record<string, unknown>;
  export type CallWhereInput = WhereInput;
  export type CallResultWhereInput = WhereInput;
  export type AppointmentGetPayload<T> = [T] extends [never]
    ? never
    : import("./types").Appointment & {
        lead: Pick<import("./types").Lead, "id" | "name" | "phone" | "email">;
      };
}
