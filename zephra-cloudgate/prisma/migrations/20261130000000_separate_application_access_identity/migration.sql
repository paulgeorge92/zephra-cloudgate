BEGIN IMMEDIATE;

ALTER TABLE "Application" ADD COLUMN "accessAppId" TEXT;

-- The previous publishing and import paths used the Cloudflare Access ID as the local primary key.
UPDATE "Application" SET "accessAppId" = "id" WHERE "exposureType" <> 'LOCAL';

CREATE UNIQUE INDEX "Application_accessAppId_key" ON "Application"("accessAppId");

COMMIT;
