CREATE TABLE IF NOT EXISTS "GatewayLogCheckpoint" (
    "accountId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "lastSuccessfulFetchAt" DATETIME NOT NULL,
    "windowEnd" DATETIME NOT NULL,
    PRIMARY KEY ("accountId", "category")
);
