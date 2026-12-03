CREATE TABLE "AccessGrantEmail" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "accessAppId" TEXT NOT NULL,
    "applicationName" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "failure" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE INDEX "AccessGrantEmail_status_createdAt_idx" ON "AccessGrantEmail"("status", "createdAt");
CREATE INDEX "AccessGrantEmail_accountId_createdAt_idx" ON "AccessGrantEmail"("accountId", "createdAt");
