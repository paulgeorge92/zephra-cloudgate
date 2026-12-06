ALTER TABLE "LogImportHistory" ADD COLUMN "accountId" TEXT;
ALTER TABLE "LogImportHistory" ADD COLUMN "trigger" TEXT;
ALTER TABLE "LogImportHistory" ADD COLUMN "leaseUntil" DATETIME;

CREATE INDEX IF NOT EXISTS "LogImportHistory_accountId_started_at_id_idx"
ON "LogImportHistory"("accountId", "started_at", "id");

CREATE TABLE IF NOT EXISTS "GatewayLogImportAttempt" (
  "runId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "windowStart" DATETIME NOT NULL,
  "windowEnd" DATETIME NOT NULL,
  "attempts" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "startedAt" DATETIME,
  "finishedAt" DATETIME,
  "reason" TEXT,
  PRIMARY KEY ("runId", "category", "windowStart")
);

-- A retained window is evidence of its current run's account.
WITH owners AS (
  SELECT "runId", min("accountId") AS "accountId"
  FROM "GatewayLogImportWindow"
  GROUP BY "runId"
  HAVING count(DISTINCT "accountId") = 1
)
UPDATE "LogImportHistory"
SET "accountId" = (SELECT owners."accountId" FROM owners WHERE owners."runId" = "LogImportHistory"."id")
WHERE "accountId" IS NULL AND "job_name" = 'cloudflare24HrLogs';

INSERT OR IGNORE INTO "GatewayLogImportAttempt"
  ("runId", "category", "windowStart", "windowEnd", "attempts", "status", "finishedAt", "reason")
SELECT w."runId", w."category", w."windowStart", w."windowEnd", w."attempts", w."status", w."finishedAt", w."lastError"
FROM "GatewayLogImportWindow" w
JOIN "LogImportHistory" h ON h."id" = w."runId" AND h."accountId" = w."accountId"
WHERE h."job_name" = 'cloudflare24HrLogs' AND w."status" IN ('SUCCESS', 'PENDING_RETRY', 'SKIPPED');
