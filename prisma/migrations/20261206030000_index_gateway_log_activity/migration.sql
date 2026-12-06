ALTER TABLE "CloudflareDNSLog" ADD COLUMN "sourceAccountId" TEXT;
ALTER TABLE "CloudflareDNSLog" ADD COLUMN "eventTimeMs" BIGINT;

UPDATE "CloudflareDNSLog"
SET "eventTimeMs" = CASE
  WHEN typeof("datetime") IN ('integer', 'real') THEN
    CAST(ROUND(CASE WHEN abs("datetime") < 100000000000 THEN "datetime" * 1000 ELSE "datetime" END) AS INTEGER)
  ELSE CAST(ROUND((julianday("datetime") - 2440587.5) * 86400000) AS INTEGER) END
WHERE "eventTimeMs" IS NULL;

-- Older DNS rows have no verified source account.

CREATE INDEX IF NOT EXISTS "CloudflareDNSLog_sourceAccountId_eventTimeMs_id_idx"
ON "CloudflareDNSLog"("sourceAccountId", "eventTimeMs", "id");
CREATE INDEX IF NOT EXISTS "CloudflareDNSLog_eventTimeMs_id_idx"
ON "CloudflareDNSLog"("eventTimeMs", "id");

ALTER TABLE "CloudflareNetworkLog" ADD COLUMN "sourceAccountId" TEXT;
ALTER TABLE "CloudflareNetworkLog" ADD COLUMN "eventTimeMs" BIGINT;

UPDATE "CloudflareNetworkLog"
SET "eventTimeMs" = CASE
  WHEN typeof("datetime") IN ('integer', 'real') THEN
    CAST(ROUND(CASE WHEN abs("datetime") < 100000000000 THEN "datetime" * 1000 ELSE "datetime" END) AS INTEGER)
  ELSE CAST(ROUND((julianday("datetime") - 2440587.5) * 86400000) AS INTEGER) END
WHERE "eventTimeMs" IS NULL;

UPDATE "CloudflareNetworkLog"
SET "sourceAccountId" = lower(trim("account_id"))
WHERE "sourceAccountId" IS NULL AND length(trim("account_id")) = 32
  AND lower(trim("account_id")) NOT GLOB '*[^0-9a-f]*';

CREATE INDEX IF NOT EXISTS "CloudflareNetworkLog_sourceAccountId_eventTimeMs_id_idx"
ON "CloudflareNetworkLog"("sourceAccountId", "eventTimeMs", "id");
CREATE INDEX IF NOT EXISTS "CloudflareNetworkLog_eventTimeMs_id_idx"
ON "CloudflareNetworkLog"("eventTimeMs", "id");

ALTER TABLE "CloudflareHTTPLog" ADD COLUMN "sourceAccountId" TEXT;
ALTER TABLE "CloudflareHTTPLog" ADD COLUMN "eventTimeMs" BIGINT;

UPDATE "CloudflareHTTPLog"
SET "eventTimeMs" = CASE
  WHEN typeof("datetime") IN ('integer', 'real') THEN
    CAST(ROUND(CASE WHEN abs("datetime") < 100000000000 THEN "datetime" * 1000 ELSE "datetime" END) AS INTEGER)
  ELSE CAST(ROUND((julianday("datetime") - 2440587.5) * 86400000) AS INTEGER) END
WHERE "eventTimeMs" IS NULL;

UPDATE "CloudflareHTTPLog"
SET "sourceAccountId" = lower(trim("account_id"))
WHERE "sourceAccountId" IS NULL AND length(trim("account_id")) = 32
  AND lower(trim("account_id")) NOT GLOB '*[^0-9a-f]*';

CREATE INDEX IF NOT EXISTS "CloudflareHTTPLog_sourceAccountId_eventTimeMs_id_idx"
ON "CloudflareHTTPLog"("sourceAccountId", "eventTimeMs", "id");
CREATE INDEX IF NOT EXISTS "CloudflareHTTPLog_eventTimeMs_id_idx"
ON "CloudflareHTTPLog"("eventTimeMs", "id");

