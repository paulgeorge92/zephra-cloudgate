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
  if (!hasLocalAdmin) {
    const hasMigrationHistory = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_prisma_migrations'").get();
    if (hasMigrationHistory) {
      throw new Error('This database is managed by Prisma. Run prisma migrate deploy before starting CloudGate.');
    }
    const migration = path.join(__dirname, '..', 'prisma', 'migrations', '20261129000000_separate_local_admin_and_directory', 'migration.sql');
    db.exec(fs.readFileSync(migration, 'utf8'));
  }
} finally {
  db.close();
}
console.log(`SQLite schema ready at ${resolvedPath}`);
