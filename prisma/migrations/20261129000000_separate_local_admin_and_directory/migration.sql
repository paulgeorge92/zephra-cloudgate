BEGIN IMMEDIATE;

-- Keep the administrator's UUID, password hash, and timestamps.
CREATE TABLE "LocalAdmin" (
    "slot" INTEGER NOT NULL PRIMARY KEY DEFAULT 1,
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password" TEXT,
    "sessionVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "LocalAdmin_id_key" ON "LocalAdmin"("id");

INSERT INTO "LocalAdmin" ("slot", "id", "email", "name", "password", "createdAt", "updatedAt")
SELECT 1, "id", lower(trim("email")), "name", "password", "createdAt", "updatedAt"
FROM "User" WHERE "role" = 'ADMIN';

CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "cloudflareId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

INSERT INTO "new_User" ("id", "email", "name", "role", "cloudflareId", "createdAt", "updatedAt")
SELECT "id", lower(trim("email")), "name", "role", NULLIF(trim("cloudflareId"), ''), "createdAt", "updatedAt"
FROM "User" WHERE "role" <> 'ADMIN';

-- Older imports could attach a Cloudflare member ID to the local admin.
-- Preserve that membership as a separate directory row when it is not already linked.
UPDATE "new_User"
SET "cloudflareId" = (
    SELECT trim(u."cloudflareId") FROM "User" u
    WHERE u."role" = 'ADMIN' AND lower(trim(u."email")) = "new_User"."email"
)
WHERE "cloudflareId" IS NULL AND EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."role" = 'ADMIN' AND lower(trim(u."email")) = "new_User"."email"
    AND NULLIF(trim(u."cloudflareId"), '') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "new_User" d WHERE d."cloudflareId" = trim(u."cloudflareId"))
);

INSERT INTO "new_User" ("id", "email", "name", "role", "cloudflareId", "createdAt", "updatedAt")
SELECT lower(hex(randomblob(16))), lower(trim(u."email")), u."name", 'MEMBER', trim(u."cloudflareId"), u."createdAt", u."updatedAt"
FROM "User" u
WHERE u."role" = 'ADMIN' AND NULLIF(trim(u."cloudflareId"), '') IS NOT NULL
AND NOT EXISTS (
    SELECT 1 FROM "new_User" d WHERE d."cloudflareId" = trim(u."cloudflareId")
);

DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "User_cloudflareId_key" ON "User"("cloudflareId");

COMMIT;
