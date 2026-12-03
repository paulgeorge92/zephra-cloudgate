/* eslint-disable @typescript-eslint/no-require-imports -- The SQLite initializer is a CommonJS entry point. */
const fs = require('fs');
const path = require('path');
const { createHash, randomUUID } = require('node:crypto');
const Database = require('better-sqlite3');

const databaseUrl = process.env.DATABASE_URL || 'file:./data/data.db';
const dbPath = databaseUrl.replace(/^file:/, '');
const resolvedPath = path.isAbsolute(dbPath) ? dbPath : path.resolve(process.cwd(), dbPath);

fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });

const db = new Database(resolvedPath);
const migrationsDir = path.join(__dirname, '..', 'prisma', 'migrations');

function tableExists(name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function readMigration(name) {
  return fs.readFileSync(path.join(migrationsDir, name, 'migration.sql'), 'utf8');
}

function applyMigration(name, source) {
  // Older committed migrations supply their own outer transaction. The initializer
  // owns the transaction so the migration and its history are committed together.
  const sql = source.replace(/^\s*BEGIN IMMEDIATE;\s*([\s\S]*?)\s*COMMIT;\s*$/i, '$1');
  if (/(?:^|;)\s*(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|END)\b/im.test(sql) ||
      /\bPRAGMA\s+(?:foreign_keys|writable_schema)\b/i.test(sql)) {
    throw new Error(`Migration ${name} contains transaction or connection settings the SQLite initializer cannot run safely.`);
  }
  try {
    db.exec(sql);
  } catch (error) {
    throw new Error(`Migration ${name} failed and startup changes were rolled back: ${error.message}`, { cause: error });
  }
}

function checksum(sql) {
  return createHash('sha256').update(sql).digest('hex');
}

function migratePrismaDatabase() {
  const names = fs.readdirSync(migrationsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const history = db.prepare(`
    SELECT migration_name, checksum, finished_at FROM "_prisma_migrations"
    WHERE rolled_back_at IS NULL
  `).all();
  const applied = new Map();
  for (const row of history) {
    const name = row.migration_name;
    if (!row.finished_at) throw new Error(`Resolve the unfinished Prisma migration ${name} before starting CloudGate.`);
    if (!names.includes(name) || applied.has(name)) {
      throw new Error(`The SQLite migration history for ${name} does not match this CloudGate checkout.`);
    }
    applied.set(name, row.checksum);
  }

  let pending = false;
  const migrations = names.map(name => {
    const source = readMigration(name);
    const hash = checksum(source);
    if (applied.has(name)) {
      const lf = source.replace(/\r\n/g, '\n');
      if (pending || ![hash, checksum(lf), checksum(lf.replace(/\n/g, '\r\n'))].includes(applied.get(name))) {
        throw new Error(`The SQLite migration history for ${name} does not match this CloudGate checkout.`);
      }
    } else {
      pending = true;
    }
    return { name, source, hash };
  });
  const record = db.prepare(`
    INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
    VALUES (?, ?, ?, ?, ?, 1)
  `);
  for (const { name, source, hash } of migrations) {
    if (applied.has(name)) continue;
    const startedAt = new Date().toISOString();
    applyMigration(name, source);
    record.run(randomUUID(), hash, name, startedAt, new Date().toISOString());
  }
}

function initializeLegacyDatabase() {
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

  const hasLocalAdmin = tableExists('LocalAdmin');
  const hasUnpublishedHostnames = tableExists('UnpublishedTunnelHostname');
  const applicationColumns = new Set(db.pragma('table_info(Application)').map(column => column.name));
  const pending = [
    [hasLocalAdmin, '20261129000000_separate_local_admin_and_directory'],
    [applicationColumns.has('accessAppId'), '20261130000000_separate_application_access_identity'],
    [applicationColumns.has('nameManagedLocally') && applicationColumns.has('logoManagedLocally'), '20261130010000_preserve_application_presentation'],
    [hasUnpublishedHostnames, '20261130020000_track_unpublished_tunnel_hostnames'],
    [applicationColumns.has('sharedPublicHostnames'), '20261130030000_track_reused_public_hostnames'],
    [applicationColumns.has('managedResources') && applicationColumns.has('deletionProgress'), '20261203000000_track_application_cleanup'],
    [tableExists('ApplicationRollback'), '20261203010000_track_application_rollback'],
    [tableExists('AccessGrantEmail'), '20261203020000_queue_access_grant_emails'],
  ].filter(([applied]) => !applied);
  for (const [, name] of pending) {
    applyMigration(name, readMigration(name));
  }
}

try {
  db.transaction(() => {
    if (tableExists('_prisma_migrations')) migratePrismaDatabase();
    else initializeLegacyDatabase();
  }).immediate();
} finally {
  db.close();
}
console.log(`SQLite schema ready at ${resolvedPath}`);
