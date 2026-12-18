CREATE TABLE "AnalyticsState" (
  "accountId" TEXT NOT NULL PRIMARY KEY,
  "leaseToken" TEXT,
  "leaseUntilMs" BIGINT,
  "backfillInitializedAt" DATETIME,
  "mappingHash" TEXT,
  "pausedAt" DATETIME
);

CREATE TABLE "AnalyticsPartition" (
  "accountId" TEXT NOT NULL,
  "reportDate" TEXT NOT NULL,
  "sourceRevision" BIGINT NOT NULL DEFAULT 0,
  "publishedRevision" BIGINT NOT NULL DEFAULT 0,
  "definitionVersion" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL DEFAULT 'dirty',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextRetryAt" DATETIME,
  "excludedSessionRows" BIGINT NOT NULL DEFAULT 0,
  "publishedAt" DATETIME,
  "lastError" TEXT,
  PRIMARY KEY ("accountId", "reportDate")
);
CREATE INDEX "AnalyticsPartition_accountId_status_reportDate_idx" ON "AnalyticsPartition"("accountId", "status", "reportDate");

CREATE TABLE "AnalyticsRun" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "accountId" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reportDate" TEXT,
  "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" DATETIME,
  "coreRows" INTEGER NOT NULL DEFAULT 0,
  "dimensionRows" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT
);
CREATE INDEX "AnalyticsRun_accountId_startedAt_idx" ON "AnalyticsRun"("accountId", "startedAt");

CREATE TABLE "AnalyticsDailyCore" (
  "accountId" TEXT NOT NULL,
  "reportDate" TEXT NOT NULL,
  "dataset" TEXT NOT NULL,
  "userKey" TEXT NOT NULL,
  "deviceKey" TEXT NOT NULL,
  "emailKey" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "eventCount" BIGINT NOT NULL DEFAULT 0,
  "blockedCount" BIGINT NOT NULL DEFAULT 0,
  "uploadBytes" BIGINT NOT NULL DEFAULT 0,
  "downloadBytes" BIGINT NOT NULL DEFAULT 0,
  "uploadKnown" BIGINT NOT NULL DEFAULT 0,
  "downloadKnown" BIGINT NOT NULL DEFAULT 0,
  "lastObservedMs" BIGINT,
  PRIMARY KEY ("accountId", "reportDate", "dataset", "userKey", "deviceKey", "emailKey", "action")
);
CREATE INDEX "AnalyticsDailyCore_accountId_userKey_reportDate_idx" ON "AnalyticsDailyCore"("accountId", "userKey", "reportDate");
CREATE INDEX "AnalyticsDailyCore_accountId_deviceKey_reportDate_idx" ON "AnalyticsDailyCore"("accountId", "deviceKey", "reportDate");

CREATE TABLE "AnalyticsHourlyCore" (
  "accountId" TEXT NOT NULL,
  "reportDate" TEXT NOT NULL,
  "hourStartMs" BIGINT NOT NULL,
  "dataset" TEXT NOT NULL,
  "userKey" TEXT NOT NULL,
  "deviceKey" TEXT NOT NULL,
  "emailKey" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "eventCount" BIGINT NOT NULL DEFAULT 0,
  "blockedCount" BIGINT NOT NULL DEFAULT 0,
  "uploadBytes" BIGINT NOT NULL DEFAULT 0,
  "downloadBytes" BIGINT NOT NULL DEFAULT 0,
  "uploadKnown" BIGINT NOT NULL DEFAULT 0,
  "downloadKnown" BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY ("accountId", "reportDate", "hourStartMs", "dataset", "userKey", "deviceKey", "emailKey", "action")
);
CREATE INDEX "AnalyticsHourlyCore_accountId_userKey_hourStartMs_idx" ON "AnalyticsHourlyCore"("accountId", "userKey", "hourStartMs");
CREATE INDEX "AnalyticsHourlyCore_accountId_deviceKey_hourStartMs_idx" ON "AnalyticsHourlyCore"("accountId", "deviceKey", "hourStartMs");

CREATE TABLE "AnalyticsDailyDimension" (
  "accountId" TEXT NOT NULL,
  "reportDate" TEXT NOT NULL,
  "dataset" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "dimensionKey" TEXT NOT NULL,
  "userKey" TEXT NOT NULL,
  "deviceKey" TEXT NOT NULL,
  "emailKey" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "eventCount" BIGINT NOT NULL DEFAULT 0,
  "blockedCount" BIGINT NOT NULL DEFAULT 0,
  "uploadBytes" BIGINT NOT NULL DEFAULT 0,
  "downloadBytes" BIGINT NOT NULL DEFAULT 0,
  "uploadKnown" BIGINT NOT NULL DEFAULT 0,
  "downloadKnown" BIGINT NOT NULL DEFAULT 0,
  "lastObservedMs" BIGINT,
  PRIMARY KEY ("accountId", "reportDate", "dataset", "kind", "dimensionKey", "userKey", "deviceKey", "emailKey", "action")
);
CREATE INDEX "AnalyticsDailyDimension_accountId_kind_reportDate_dimensionKey_idx" ON "AnalyticsDailyDimension"("accountId", "kind", "reportDate", "dimensionKey");
CREATE INDEX "AnalyticsDailyDimension_accountId_kind_userKey_reportDate_idx" ON "AnalyticsDailyDimension"("accountId", "kind", "userKey", "reportDate");
CREATE INDEX "AnalyticsDailyDimension_accountId_kind_deviceKey_reportDate_idx" ON "AnalyticsDailyDimension"("accountId", "kind", "deviceKey", "reportDate");

CREATE TABLE "AnalyticsDailyMeasurement" (
  "accountId" TEXT NOT NULL,
  "reportDate" TEXT NOT NULL,
  "dataset" TEXT NOT NULL,
  "measure" TEXT NOT NULL,
  "userKey" TEXT NOT NULL,
  "deviceKey" TEXT NOT NULL,
  "emailKey" TEXT NOT NULL,
  "sampleCount" BIGINT NOT NULL DEFAULT 0,
  "sampleSum" BIGINT NOT NULL DEFAULT 0,
  "sampleMin" BIGINT,
  "sampleMax" BIGINT,
  PRIMARY KEY ("accountId", "reportDate", "dataset", "measure", "userKey", "deviceKey", "emailKey")
);
CREATE INDEX "AnalyticsDailyMeasurement_accountId_measure_reportDate_idx" ON "AnalyticsDailyMeasurement"("accountId", "measure", "reportDate");
