CREATE TABLE "AnalyticsObservation" (
  "accountId" TEXT NOT NULL,
  "ruleId" TEXT NOT NULL,
  "endDate" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "evidence" TEXT NOT NULL,
  "computedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("accountId", "ruleId", "endDate")
);
CREATE INDEX "AnalyticsObservation_accountId_endDate_idx" ON "AnalyticsObservation"("accountId", "endDate");
