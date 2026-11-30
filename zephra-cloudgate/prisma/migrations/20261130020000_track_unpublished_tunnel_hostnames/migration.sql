CREATE TABLE "UnpublishedTunnelHostname" (
    "hostname" TEXT NOT NULL PRIMARY KEY,
    "removedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
