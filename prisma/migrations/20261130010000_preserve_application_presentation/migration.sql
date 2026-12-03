BEGIN IMMEDIATE;

-- Existing rows do not record provenance. Preserve their saved presentation, including empty logos.
ALTER TABLE "Application" ADD COLUMN "nameManagedLocally" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Application" ADD COLUMN "logoManagedLocally" BOOLEAN NOT NULL DEFAULT true;

COMMIT;
