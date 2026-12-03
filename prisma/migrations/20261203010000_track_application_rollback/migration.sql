CREATE TABLE "ApplicationRollback" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "slot" INTEGER NOT NULL DEFAULT 1,
    "applicationId" TEXT,
    "name" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "failure" TEXT
);

CREATE UNIQUE INDEX "ApplicationRollback_slot_key" ON "ApplicationRollback"("slot");
