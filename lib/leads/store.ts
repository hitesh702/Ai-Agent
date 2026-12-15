import { ConsentStatus, LeadStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { classifyPhone, phoneIdentityIsSuppressed } from "@/lib/privacy/phone-identity";

export type CreateBusinessLeadInput = {
  businessId: string;
  name: string;
  phone: string;
  email?: string | null;
  source?: string | null;
  notes?: string | null;
  status?: LeadStatus;
  company?: string | null;
  assignedTo?: string | null;
  followUpAt?: Date | null;
  followUpNote?: string | null;
  followUpReminder?: boolean;
};

/**
 * Creates a lead for one business. A phone that is already identity-suppressed
 * is stored as opted out. The raw number is not copied into a suppression row.
 */
export async function createBusinessLead(input: CreateBusinessLeadInput) {
  const classified = classifyPhone(input.phone);
  const suppressed =
    classified.kind !== "invalid" &&
    (await phoneIdentityIsSuppressed(input.businessId, classified.canonical));
  const now = new Date();
  return prisma.lead.create({
    data: {
      businessId: input.businessId,
      name: input.name,
      phone: classified.kind === "invalid" ? input.phone : classified.canonical,
      email: input.email ?? null,
      source: input.source ?? null,
      notes: input.notes ?? null,
      company: input.company ?? null,
      assignedTo: input.assignedTo ?? null,
      followUpAt: suppressed ? null : (input.followUpAt ?? null),
      followUpNote: input.followUpNote ?? null,
      followUpReminder: input.followUpReminder ?? false,
      ...(suppressed
        ? {
            doNotCall: true,
            optedOutAt: now,
            optOutReason: "Phone number is opted out",
            status: LeadStatus.NOT_INTERESTED,
            consentStatus: ConsentStatus.WITHDRAWN,
            consentAt: now,
            consentSource: "phone_suppression",
            followUpRequired: false,
          }
        : { status: input.status ?? LeadStatus.NEW }),
    },
  });
}
