const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const databaseUrl = process.env.DATABASE_URL || 'file:./data/data.db';
const dbPath = databaseUrl.replace(/^file:/, '');
const resolvedPath = path.isAbsolute(dbPath) ? dbPath : path.resolve(process.cwd(), dbPath);

fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });

const db = new Database(resolvedPath);

db.exec(`
  CREATE TABLE IF NOT EXISTS "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "password" TEXT,
    "cloudflareId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email");

  CREATE TABLE IF NOT EXISTS "Application" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "logoUrl" TEXT,
    "publicUrl" TEXT,
    "destinationType" TEXT NOT NULL,
    "destinationUrl" TEXT NOT NULL,
    "exposureType" TEXT NOT NULL,
    "tunnelId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dnsRecordId" TEXT
  );

  CREATE TABLE IF NOT EXISTS "Configuration" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "value" TEXT NOT NULL
  );
`);

try {
  const hasLocalAdmin = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'LocalAdmin'").get();
  const hasUnpublishedHostnames = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'UnpublishedTunnelHostname'").get();
  const applicationColumns = new Set(db.pragma('table_info(Application)').map(column => column.name));
  const pending = [
    [hasLocalAdmin, '20261129000000_separate_local_admin_and_directory'],
    [applicationColumns.has('accessAppId'), '20261130000000_separate_application_access_identity'],
    [applicationColumns.has('nameManagedLocally') && applicationColumns.has('logoManagedLocally'), '20261130010000_preserve_application_presentation'],
    [hasUnpublishedHostnames, '20261130020000_track_unpublished_tunnel_hostnames'],
    [applicationColumns.has('sharedPublicHostnames'), '20261130030000_track_reused_public_hostnames'],
  ].filter(([applied]) => !applied);
  if (pending.length) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_prisma_migrations'").get()) {
      throw new Error('This database is managed by Prisma. Run prisma migrate deploy before starting CloudGate.');
    }
    for (const [, name] of pending) {
      const migration = path.join(__dirname, '..', 'prisma', 'migrations', name, 'migration.sql');
      db.exec(fs.readFileSync(migration, 'utf8'));
    }
  }
} finally {
  db.close();
}
console.log(`SQLite schema ready at ${resolvedPath}`);
