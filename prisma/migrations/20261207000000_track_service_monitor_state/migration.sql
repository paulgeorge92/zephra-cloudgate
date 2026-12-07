CREATE TABLE IF NOT EXISTS "ServiceMonitorState" (
  "accountId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "lastSlot" INTEGER NOT NULL,
  "streak" INTEGER NOT NULL,
  "down" BOOLEAN NOT NULL,
  PRIMARY KEY ("accountId", "kind", "targetId")
);
