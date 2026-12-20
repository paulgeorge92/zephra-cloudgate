ALTER TABLE "LogImportHistory" ADD COLUMN "rangeStartMs" BIGINT;
ALTER TABLE "LogImportHistory" ADD COLUMN "rangeEndMs" BIGINT;
ALTER TABLE "GatewayLogExplorerWindow" ADD COLUMN "sourceCountStart" BIGINT;
ALTER TABLE "GatewayLogExplorerWindow" ADD COLUMN "sourceCountEnd" BIGINT;
ALTER TABLE "GatewayLogExplorerWindow" ADD COLUMN "storedCount" BIGINT;
ALTER TABLE "GatewayLogExplorerWindow" ADD COLUMN "verifiedAt" DATETIME;
