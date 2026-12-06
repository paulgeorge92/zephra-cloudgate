CREATE TABLE IF NOT EXISTS "GatewayNotificationDelivery" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "accountId" TEXT NOT NULL,
  "eventKey" TEXT NOT NULL,
  "runId" TEXT,
  "channel" TEXT NOT NULL,
  "recipient" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "body" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "failure" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "GatewayNotificationDelivery_accountId_eventKey_channel_key"
ON "GatewayNotificationDelivery"("accountId", "eventKey", "channel");
CREATE INDEX IF NOT EXISTS "GatewayNotificationDelivery_status_createdAt_idx"
ON "GatewayNotificationDelivery"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "GatewayNotificationDelivery_runId_accountId_idx"
ON "GatewayNotificationDelivery"("runId", "accountId");
