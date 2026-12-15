import { prisma, type DatabaseClient } from "@/lib/db";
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

type PrivacyAuditInput = {
  businessId: string;
  actorUserId?: string | null;
  event: PrivacyAuditName;
  resourceType?: string | null;
  resourceId?: string | null;
};

/**
 * Persists one audit row through the supplied client. Pass the transaction
 * client so a completion record commits or rolls back with the deletion.
 * The row stores identifiers and the event name only.
 */
export async function writePrivacyAudit(db: DatabaseClient, input: PrivacyAuditInput): Promise<{ id: string }> {
  const row = await db.privacyAuditEvent.create({
    data: {
      businessId: input.businessId,
      actorUserId: input.actorUserId ?? null,
      event: input.event,
      resourceType: input.resourceType ?? null,
      resourceId: input.resourceId ?? null,
    },
    select: { id: true },
  });
  return { id: row.id };
}

/** Application log for an audit row that has already committed. */
export function logPrivacyAudit(input: PrivacyAuditInput): void {
  securityLog("info", "privacy.audit", {
    event: input.event,
    businessId: input.businessId,
    actorUserId: input.actorUserId ?? null,
    resourceType: input.resourceType ?? null,
    resourceId: input.resourceId ?? null,
  });
}

export async function recordPrivacyAudit(input: PrivacyAuditInput): Promise<void> {
  await writePrivacyAudit(prisma, input);
  logPrivacyAudit(input);
}
