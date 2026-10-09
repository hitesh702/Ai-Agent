-- Billing usage snapshots (one row per business per billing period).
-- CreateTable
CREATE TABLE "BillingUsage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "businessId" TEXT NOT NULL,
    "periodStart" DATETIME NOT NULL,
    "periodEnd" DATETIME NOT NULL,
    "minutesUsed" INTEGER NOT NULL DEFAULT 0,
    "leadsUsed" INTEGER NOT NULL DEFAULT 0,
    "callsUsed" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BillingUsage_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "BillingUsage_businessId_idx" ON "BillingUsage"("businessId");

-- CreateIndex
CREATE UNIQUE INDEX "BillingUsage_businessId_periodStart_periodEnd_key" ON "BillingUsage"("businessId", "periodStart", "periodEnd");

