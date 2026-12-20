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
const lastLegacyMigration = '20261208000000_add_notification_email_details';

function tableExists(name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function readMigration(name) {
  return fs.readFileSync(path.join(migrationsDir, name, 'migration.sql'), 'utf8');
}

function applyLegacyCreateMigration(name) {
  // These historical migrations contain only CREATE TABLE and CREATE UNIQUE INDEX statements.
  const source = readMigration(name).replace(/^CREATE (TABLE|UNIQUE INDEX)(?= ")/gm, 'CREATE $1 IF NOT EXISTS');
  applyMigration(name, source);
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

function migrationNames() {
  return fs.readdirSync(migrationsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

function migrationRecorder() {
  return db.prepare(`
    INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
    VALUES (?, ?, ?, ?, ?, 1)
  `);
}

function migratePrismaDatabase() {
  const names = migrationNames();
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
  const record = migrationRecorder();
  for (const { name, source, hash } of migrations) {
    if (applied.has(name)) continue;
    const startedAt = new Date().toISOString();
    applyMigration(name, source);
    record.run(randomUUID(), hash, name, startedAt, new Date().toISOString());
  }
}

function initializeLegacyDatabase() {
  applyLegacyCreateMigration('20260628074909_add_cloudflare_logs_tables');
  applyLegacyCreateMigration('20260628082618_add_log_import_history');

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
  for (const name of [
    '20261206000000_provision_notifications',
    '20261206010000_track_gateway_log_checkpoints',
    '20261206020000_track_gateway_log_windows',
  ]) {
    applyMigration(name, readMigration(name));
  }

  const name = '20261206030000_index_gateway_log_activity';
  const tables = ['CloudflareDNSLog', 'CloudflareNetworkLog', 'CloudflareHTTPLog'];
  const columns = new Map(tables.map(table => [table, new Set(db.pragma(`table_info(${table})`).map(column => column.name))]));
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all();
  const indexNames = new Set(indexes.map(index => index.name));
  if (tables.some(table => !columns.get(table).has('eventTimeMs') || !columns.get(table).has('sourceAccountId')
    || !indexNames.has(`${table}_eventTimeMs_id_idx`) || !indexNames.has(`${table}_sourceAccountId_eventTimeMs_id_idx`))) {
    const sql = readMigration(name).replace(
      /^ALTER TABLE "(Cloudflare(?:DNS|Network|HTTP)Log)" ADD COLUMN "(sourceAccountId|eventTimeMs)" (?:TEXT|BIGINT);$/gm,
      (statement, table, column) => columns.get(table).has(column) ? '' : statement,
    );
    applyMigration(name, sql);
  }

  const historyMigration = '20261206040000_track_gateway_import_history';
  const historyColumns = new Set(db.pragma('table_info(LogImportHistory)').map(column => column.name));
  if (!tableExists('GatewayLogImportAttempt') || !indexNames.has('LogImportHistory_accountId_started_at_id_idx')
    || ['accountId', 'trigger', 'leaseUntil'].some(column => !historyColumns.has(column))) {
    const sql = readMigration(historyMigration).replace(
      /^ALTER TABLE "LogImportHistory" ADD COLUMN "(accountId|trigger|leaseUntil)" (?:TEXT|DATETIME);$/gm,
      (statement, column) => historyColumns.has(column) ? '' : statement,
    );
    applyMigration(historyMigration, sql);
  }

  const deliveryMigration = '20261206050000_queue_gateway_notifications';
  applyMigration(deliveryMigration, readMigration(deliveryMigration));
  const serviceMonitorMigration = '20261207000000_track_service_monitor_state';
  applyMigration(serviceMonitorMigration, readMigration(serviceMonitorMigration));
  if (!db.pragma('table_info(GatewayNotificationDelivery)').some(column => column.name === 'emailDetails')) {
    applyMigration(lastLegacyMigration, readMigration(lastLegacyMigration));
  }
}

function adoptLegacyHistory() {
  // Historical migrations ran through the legacy initializer above. Record that
  // baseline once so new migrations also reach existing portable installations.
  const names = migrationNames();
  const last = names.indexOf(lastLegacyMigration);
  if (last === -1) throw new Error('The legacy CloudGate migration baseline is missing.');
  db.exec(`CREATE TABLE "_prisma_migrations" (
    "id" TEXT PRIMARY KEY NOT NULL, "checksum" TEXT NOT NULL, "finished_at" DATETIME,
    "migration_name" TEXT NOT NULL, "logs" TEXT, "rolled_back_at" DATETIME,
    "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "applied_steps_count" INTEGER NOT NULL DEFAULT 0
  )`);
  const record = migrationRecorder();
  const adoptedAt = new Date().toISOString();
  for (const name of names.slice(0, last + 1)) {
    record.run(randomUUID(), checksum(readMigration(name)), name, adoptedAt, adoptedAt);
  }
}

try {
  db.transaction(() => {
    if (!tableExists('_prisma_migrations')) {
      initializeLegacyDatabase();
      adoptLegacyHistory();
    }
    migratePrismaDatabase();
  }).immediate();
  // Journal mode is persistent and must be changed outside the migration transaction.
  // WAL lets the UI read the last committed snapshot while imports publish writes.
  const journalMode = db.pragma('journal_mode = WAL', { simple: true });
  if (journalMode !== 'wal') throw new Error(`SQLite WAL mode is required; got ${journalMode}.`);
} catch (error) {
  if (error?.code === 'SQLITE_BUSY') {
    throw new Error(`SQLite database is locked at ${resolvedPath}. Stop CloudGate and any other process using this database, then rerun npm run db:init. Do not delete the SQLite journal file.`, { cause: error });
  }
  throw error;
} finally {
  db.close();
}
console.log(`SQLite schema ready at ${resolvedPath}`);
