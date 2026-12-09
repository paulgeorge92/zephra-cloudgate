CREATE TABLE "GatewayDnsRankingHour" (
    "accountId" TEXT NOT NULL,
    "hourMs" BIGINT NOT NULL,
    "counts" TEXT,
    PRIMARY KEY ("accountId", "hourMs")
);

CREATE TABLE "GatewayDnsRankingRefresh" (
    "accountId" TEXT NOT NULL PRIMARY KEY,
    "revision" BIGINT NOT NULL DEFAULT 0,
    "publishedRevision" BIGINT,
    "lastSlotMs" BIGINT,
    "leaseToken" TEXT,
    "leaseUntilMs" BIGINT,
    "snapshots" TEXT
);
