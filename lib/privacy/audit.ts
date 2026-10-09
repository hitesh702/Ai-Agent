import { prisma } from "@/lib/db";
import { securityLog } from "@/lib/security/log";

export type PrivacyAuditName =
  | "DATA_DELETION_REQUESTED"
  | "DATA_DELETED"
  | "LEAD_OPTED_OUT"
  | "CONSENT_GRANTED"
  | "CONSENT_WITHDRAWN"
  | "CONSENT_UPDATED"
  | "PRIVACY_SETTINGS_UPDATED"
  | "RETENTION_RUN";

export async function recordPrivacyAudit(input: {
  businessId: string;
  actorUserId?: string | null;
  event: PrivacyAuditName;
  resourceType?: string | null;
  resourceId?: string | null;
}): Promise<void> {
  await prisma.privacyAuditEvent.create({
    data: {
      businessId: input.businessId,
      actorUserId: input.actorUserId ?? null,
      event: input.event,
      resourceType: input.resourceType ?? null,
      resourceId: input.resourceId ?? null,
    },
  });
  securityLog("info", "privacy.audit", {
    event: input.event,
    businessId: input.businessId,
    actorUserId: input.actorUserId ?? null,
    resourceType: input.resourceType ?? null,
    resourceId: input.resourceId ?? null,
  });
}
