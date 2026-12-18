CREATE TABLE "AnalyticsApplicationMapping" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "accountId" TEXT NOT NULL,
  "applicationId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "normalizedKey" TEXT NOT NULL,
  "validFromMs" BIGINT NOT NULL,
  "verifiedThroughMs" BIGINT NOT NULL,
  "retiredAtMs" BIGINT,
  "provenance" TEXT NOT NULL,
  "historicalName" TEXT
);
CREATE INDEX "AnalyticsApplicationMapping_accountId_kind_normalizedKey_validFromMs_idx" ON "AnalyticsApplicationMapping"("accountId", "kind", "normalizedKey", "validFromMs");
CREATE INDEX "AnalyticsApplicationMapping_accountId_applicationId_retiredAtMs_idx" ON "AnalyticsApplicationMapping"("accountId", "applicationId", "retiredAtMs");
-- Existing definition-1 service assignments have no historical provenance.
-- Queue the existing worker; retain raw records and the previous published totals.
UPDATE "AnalyticsPartition" SET "sourceRevision" = "sourceRevision" + 1,
  "status" = 'dirty', "attempts" = 0, "nextRetryAt" = NULL;
