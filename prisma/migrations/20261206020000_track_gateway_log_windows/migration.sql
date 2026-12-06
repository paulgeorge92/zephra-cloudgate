CREATE TABLE IF NOT EXISTS "GatewayLogImportWindow" (
    "accountId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "windowStart" DATETIME NOT NULL,
    "windowEnd" DATETIME NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL,
    "runId" TEXT NOT NULL,
    "cycleAt" DATETIME NOT NULL,
    "leaseUntil" DATETIME,
    "finishedAt" DATETIME,
    "lastError" TEXT,
    PRIMARY KEY ("accountId", "category", "windowStart")
);
