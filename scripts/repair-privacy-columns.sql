-- CallAI: Safe additive privacy schema repair
-- Adds missing fields without dropping existing tables or records.

ALTER TABLE "Business"
ADD COLUMN "recordingEnabled" BOOLEAN NOT NULL DEFAULT 1;

ALTER TABLE "Business"
ADD COLUMN "recordingDisclosureEnabled" BOOLEAN NOT NULL DEFAULT 1;

ALTER TABLE "Business"
ADD COLUMN "recordingDisclosureText" TEXT;

ALTER TABLE "Business"
ADD COLUMN "aiDisclosureEnabled" BOOLEAN NOT NULL DEFAULT 1;

ALTER TABLE "Business"
ADD COLUMN "aiDisclosureText" TEXT;

ALTER TABLE "Business"
ADD COLUMN "privacyContactEmail" TEXT;

ALTER TABLE "Lead"
ADD COLUMN "optedOutAt" DATETIME;

ALTER TABLE "Lead"
ADD COLUMN "optOutReason" TEXT;

ALTER TABLE "Lead"
ADD COLUMN "consentStatus" TEXT NOT NULL DEFAULT 'UNKNOWN';

ALTER TABLE "Lead"
ADD COLUMN "consentSource" TEXT;

ALTER TABLE "Lead"
ADD COLUMN "consentAt" DATETIME;

ALTER TABLE "Lead"
ADD COLUMN "consentVersion" TEXT;

CREATE INDEX IF NOT EXISTS "Lead_businessId_doNotCall_idx"
ON "Lead"("businessId", "doNotCall");

CREATE TABLE IF NOT EXISTS "PrivacyAuditEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "businessId" TEXT NOT NULL,
    "actorUserId" TEXT,
    "event" TEXT NOT NULL,
    "resourceType" TEXT,
    "resourceId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "PrivacyAuditEvent_businessId_createdAt_idx"
ON "PrivacyAuditEvent"("businessId", "createdAt");

CREATE INDEX IF NOT EXISTS "PrivacyAuditEvent_createdAt_idx"
ON "PrivacyAuditEvent"("createdAt");