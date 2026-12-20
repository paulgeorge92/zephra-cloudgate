/* eslint-disable @typescript-eslint/no-require-imports -- The launcher and its test use CommonJS. */
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Database = require('better-sqlite3');

test('dev startup gives the SQLite initializer the selected database and propagates failure', (t) => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'cloudgate-dev-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const project = path.join(fixture, 'project');
  const scripts = path.join(project, 'scripts');
  mkdirSync(scripts, { recursive: true });
  copyFileSync(path.join(__dirname, 'dev-watch.js'), path.join(scripts, 'dev-watch.js'));
  writeFileSync(path.join(scripts, 'init-sqlite.js'), 'console.log(process.env.DATABASE_URL); process.exitCode = 7;');

  const env = { ...process.env, NODE_PATH: path.join(__dirname, '..', 'node_modules') };
  delete env.DATABASE_URL;
  delete env.NODE_OPTIONS;
  const run = expected => {
    const result = spawnSync(process.execPath, [path.join(scripts, 'dev-watch.js')], { encoding: 'utf8', env });
    assert.ifError(result.error);
    assert.equal(result.status, 7, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  };

  run('file:./data/data.db');
  writeFileSync(path.join(fixture, '.env'), 'DATABASE_URL=file:./parent.db\n');
  run('file:./parent.db');
  writeFileSync(path.join(project, '.env'), 'DATABASE_URL=file:./project.db\n');
  run('file:./project.db');
  env.DATABASE_URL = 'file:./shell.db';
  run('file:./shell.db');
});

test('the development runtime prevents Node watch messages from reaching Next.js workers', (t) => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'cloudgate-watch-worker-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const worker = path.join(fixture, 'worker.cjs');
  const program = path.join(fixture, 'run-worker.cjs');
  writeFileSync(worker, "exports.ping = () => 'pong';");
  // Next's worker inherits execArgv. A script path keeps the test program out of those flags.
  writeFileSync(program, `
    const { Worker } = require(${JSON.stringify(require.resolve('next/dist/compiled/jest-worker'))});
    const worker = new Worker(process.argv[2], { numWorkers: 1, maxRetries: 0 });
    async function run() {
      try {
        console.log(await worker.ping());
      } finally {
        await worker.end();
      }
    }
    run().catch(error => { console.error(error); process.exitCode = 1; });
  `);
  const env = { ...process.env, WATCH_REPORT_DEPENDENCIES: '1' };
  delete env.NODE_OPTIONS;
  const result = spawnSync(process.execPath, [
    '-r', path.join(__dirname, 'dev-watch-runtime.js'), program, worker,
  ], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8', timeout: 10000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'pong');
  assert.doesNotMatch(result.stderr, /Unexpected response from worker/);
});

function seedTraffic(db, table, datetime, accountId) {
  const columns = db.pragma(`table_info(${table})`);
  const values = columns.map(({ name, type }) => {
    if (name === 'datetime') return datetime;
    if (name === 'account_id' || name === 'tenant_configuration_account_id') return accountId;
    if (name === 'id') return table;
    if (type === 'DATETIME') return '2026-12-06T09:00:00.000Z';
    if (type === 'BOOLEAN' || type === 'INTEGER' || type === 'REAL') return 0;
    if (type.startsWith('JSON')) return '[]';
    return 'fixture';
  });
  db.prepare(`INSERT INTO "${table}" (${columns.map(({ name }) => `"${name}"`).join(', ')})
    VALUES (${columns.map(() => '?').join(', ')})`).run(...values);
}

const explorerMigration = '20261211000000_ingest_log_explorer';
const verifiedRangeMigration = '20261220000000_verify_log_explorer_ranges';
const progressMigration = '20261220010000_log_import_progress';
const analyticsMigrations = ['20261211010000_background_analytics', '20261211020000_background_analytics_observations', '20261217010000_analytics_mapping_readiness'];

function prismaDatabaseFixture(t, omit = []) {
  const root = path.join(__dirname, '..');
  const fixture = mkdtempSync(path.join(tmpdir(), 'cloudgate-prisma-upgrade-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const sourceMigrations = path.join(root, 'prisma', 'migrations');
  const scripts = path.join(fixture, 'scripts');
  mkdirSync(scripts);
  const initializer = path.join(scripts, 'init-sqlite.js');
  copyFileSync(path.join(__dirname, 'init-sqlite.js'), initializer);
  const migrations = path.join(fixture, 'prisma', 'migrations');
  cpSync(sourceMigrations, migrations, { recursive: true,
    filter: entry => ![...analyticsMigrations, verifiedRangeMigration, progressMigration, ...omit].includes(path.basename(entry)) });
  const dbPath = path.join(fixture, 'prisma-managed.db');
  const env = { ...process.env, DATABASE_URL: 'file:' + dbPath, NODE_PATH: path.join(root, 'node_modules') };
  delete env.NODE_OPTIONS;
  const upgrade = '20261203000000_track_application_cleanup';
  const pending = path.join(migrations, upgrade, 'migration.sql');
  function inspect(read) {
    const db = new Database(dbPath);
    try { return read(db); } finally { db.close(); }
  }
  inspect(db => {
    db.exec(`CREATE TABLE "_prisma_migrations" (
      "id" TEXT PRIMARY KEY NOT NULL, "checksum" TEXT NOT NULL, "finished_at" DATETIME,
      "migration_name" TEXT NOT NULL, "logs" TEXT, "rolled_back_at" DATETIME,
      "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "applied_steps_count" INTEGER NOT NULL DEFAULT 0
    )`);
    const record = db.prepare('INSERT INTO "_prisma_migrations" (id, checksum, migration_name, finished_at, applied_steps_count) VALUES (?, ?, ?, CURRENT_TIMESTAMP, 1)');
    for (const name of readdirSync(migrations, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()) {
      if (name === upgrade) break;
      const sql = readFileSync(path.join(migrations, name, 'migration.sql'), 'utf8');
      db.exec(sql);
      record.run(randomUUID(), createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex'), name);
    }
    db.exec(`
      INSERT INTO "Application" (id, name, "publicUrl", "destinationUrl", "destinationType", "exposureType", "accessAppId", "updatedAt")
      VALUES ('app-1', 'Existing app', '["https://wiki.example.test"]', 'http://wiki.internal:8080', 'URI', 'PUBLIC', 'access-1', CURRENT_TIMESTAMP);
      INSERT INTO "LocalAdmin" (id, email, name, password, "updatedAt")
      VALUES ('admin-1', 'admin@example.test', 'Existing admin', 'test-hash', CURRENT_TIMESTAMP);
      INSERT INTO "User" (id, email, name, role, "cloudflareId", "updatedAt")
      VALUES ('member-1', 'member@example.test', 'Existing member', 'MEMBER', 'cf-member-1', CURRENT_TIMESTAMP);
      INSERT INTO "Configuration" (id, name, value) VALUES ('config-1', 'configured', 'test-value');
      INSERT INTO "LogImportHistory" (id, job_name, started_at, status) VALUES ('job-1', 'Cloudflare logs', CURRENT_TIMESTAMP, 'SUCCESS');
    `);
    seedTraffic(db, 'CloudflareDNSLog', '2026-12-06T09:00:00.123+00:00', 'a'.repeat(32));
    seedTraffic(db, 'CloudflareNetworkLog', 1_780_000_000, 'A'.repeat(32));
    seedTraffic(db, 'CloudflareHTTPLog', 1_780_000_000_123, 'unverified');
  });
  const run = () => spawnSync(process.execPath, [initializer], { cwd: fixture, env, encoding: 'utf8', timeout: 10000 });
  return { inspect, run, pending, upgrade, initializer, env, cwd: fixture };
}

test('SQLite initialization enables concurrent readers during writes on fresh and upgraded databases', t => {
  const { inspect, run, initializer, env, cwd } = prismaDatabaseFixture(t);
  const upgraded = run();
  assert.equal(upgraded.status, 0, upgraded.stderr);
  const freshPath = path.join(cwd, 'fresh-wal.db');
  const fresh = spawnSync(process.execPath, [initializer], {
    cwd, env: { ...env, DATABASE_URL: 'file:' + freshPath }, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(fresh.status, 0, fresh.stderr);

  for (const dbPath of [path.join(cwd, 'prisma-managed.db'), freshPath]) {
    const writer = new Database(dbPath);
    const reader = new Database(dbPath, { readonly: true, timeout: 100 });
    try {
      assert.equal(writer.pragma('journal_mode', { simple: true }), 'wal');
      writer.exec('BEGIN EXCLUSIVE');
      assert.ok(reader.prepare('SELECT COUNT(*) AS count FROM "_prisma_migrations"').get().count > 0);
    } finally {
      if (writer.inTransaction) writer.exec('ROLLBACK');
      reader.close();
      writer.close();
    }
  }
  inspect(db => assert.equal(db.pragma('journal_mode', { simple: true }), 'wal'));
});

test('SQLite initialization reports an active database lock without altering the journal', t => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'cloudgate-locked-init-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const dbPath = path.join(fixture, 'locked.db');
  const writer = new Database(dbPath);
  try {
    writer.exec('CREATE TABLE example (id INTEGER)');
    writer.exec('BEGIN EXCLUSIVE');
    const env = { ...process.env, DATABASE_URL: 'file:' + dbPath };
    delete env.NODE_OPTIONS;
    const result = spawnSync(process.execPath, [path.join(__dirname, 'init-sqlite.js')], {
      cwd: path.join(__dirname, '..'), env, encoding: 'utf8', timeout: 15000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /SQLite database is locked/);
    assert.match(result.stderr, /Stop CloudGate and any other process/);
    assert.equal(writer.pragma('journal_mode', { simple: true }), 'delete');
  } finally {
    if (writer.inTransaction) writer.exec('ROLLBACK');
    writer.close();
  }
});

test('dev SQLite initialization preserves existing records and records the upgrade once during simultaneous startups', async t => {
  const { inspect, upgrade, pending, initializer, env, cwd } = prismaDatabaseFixture(t);
  const readExisting = db => ({
    app: db.prepare('SELECT id, name, "publicUrl", "destinationUrl", "accessAppId", "updatedAt" FROM "Application"').all(),
    admin: db.prepare('SELECT * FROM "LocalAdmin"').all(),
    users: db.prepare('SELECT * FROM "User"').all(),
    config: db.prepare('SELECT * FROM "Configuration"').all(),
    logs: db.prepare('SELECT id, job_name, started_at, completed_at, status, message FROM "LogImportHistory"').all(),
  });
  const before = inspect(readExisting);
  const launch = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [initializer], { cwd, env, timeout: 10000, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(stderr || `Exit code ${code}`)));
  });
  await Promise.all([launch(), launch()]);
  assert.deepEqual(inspect(readExisting), before);
  inspect(db => {
    assert.deepEqual(db.prepare('SELECT "managedResources", "deletionProgress" FROM "Application"').get(),
      { managedResources: null, deletionProgress: null });
    const history = db.prepare('SELECT * FROM "_prisma_migrations" WHERE migration_name = ?').all(upgrade);
    assert.equal(history.length, 1);
    assert.equal(history[0].checksum, createHash('sha256').update(readFileSync(pending)).digest('hex'));
    assert.ok(history[0].finished_at);
    assert.equal(db.prepare('SELECT count(*) AS count FROM "ApplicationRollback"').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM "AccessGrantEmail"').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM "Notification"').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM "GatewayLogCheckpoint"').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM "GatewayLogImportWindow"').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM "GatewayLogImportAttempt"').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM "GatewayNotificationDelivery"').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM "ServiceMonitorState"').get().count, 0);
    assert.deepEqual(db.prepare('SELECT accountId, trigger, leaseUntil FROM "LogImportHistory" WHERE id = ?').get('job-1'),
      { accountId: null, trigger: null, leaseUntil: null });
    assert.deepEqual(db.prepare('SELECT datetime, sourceAccountId, eventTimeMs FROM "CloudflareDNSLog"').get(), {
      datetime: '2026-12-06T09:00:00.123+00:00', sourceAccountId: null, eventTimeMs: Date.parse('2026-12-06T09:00:00.123Z'),
    });
    assert.deepEqual(db.prepare('SELECT datetime, sourceAccountId, eventTimeMs FROM "CloudflareNetworkLog"').get(), {
      datetime: 1_780_000_000, sourceAccountId: 'a'.repeat(32), eventTimeMs: 1_780_000_000_000,
    });
    assert.deepEqual(db.prepare('SELECT datetime, sourceAccountId, eventTimeMs FROM "CloudflareHTTPLog"').get(), {
      datetime: 1_780_000_000_123, sourceAccountId: null, eventTimeMs: 1_780_000_000_123,
    });
  });
});

test('SQLite startup provisions traffic tables on fresh and legacy databases without replacing existing rows', t => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'cloudgate-log-tables-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const root = path.join(__dirname, '..');
  const initializer = path.join(__dirname, 'init-sqlite.js');
  const run = dbPath => {
    const env = { ...process.env, DATABASE_URL: 'file:' + dbPath };
    delete env.NODE_OPTIONS;
    const result = spawnSync(process.execPath, [initializer], { cwd: root, env, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
  };
  const fresh = path.join(fixture, 'fresh.db');
  const legacy = path.join(fixture, 'legacy.db');
  const tables = ['CloudflareDNSLog', 'CloudflareNetworkLog', 'CloudflareHTTPLog', 'LogImportHistory', 'Notification',
    'GatewayLogCheckpoint', 'GatewayLogImportWindow', 'GatewayLogImportAttempt', 'GatewayNotificationDelivery', 'ServiceMonitorState'];
  const inspect = (dbPath, check) => {
    const db = new Database(dbPath);
    try { check(db); } finally { db.close(); }
  };

  run(fresh);
  inspect(fresh, db => {
    for (const table of [...tables, 'CloudflareNetworkSession', 'GatewayLogExplorerWindow', 'GatewayLogExplorerState']) {
      assert.equal(db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').get('table', table)?.name, table);
    }
  });
  const prior = path.join(fixture, 'before-explorer');
  mkdirSync(path.join(prior, 'scripts'), { recursive: true });
  const oldInitializer = path.join(prior, 'scripts', 'init-sqlite.js');
  copyFileSync(initializer, oldInitializer);
  cpSync(path.join(root, 'prisma', 'migrations'), path.join(prior, 'prisma', 'migrations'),
    { recursive: true, filter: file => ![explorerMigration, verifiedRangeMigration, progressMigration, ...analyticsMigrations].includes(path.basename(file)) });
  const priorEnv = { ...process.env, DATABASE_URL: 'file:' + legacy, NODE_PATH: path.join(root, 'node_modules') };
  delete priorEnv.NODE_OPTIONS;
  const oldInit = spawnSync(process.execPath, [oldInitializer], { cwd: prior, env: priorEnv, encoding: 'utf8', timeout: 10000 });
  assert.equal(oldInit.status, 0, oldInit.stderr);
  inspect(legacy, db => {
    db.exec(`
      DROP TABLE "_prisma_migrations";
      DROP TABLE "GatewayDnsRankingHour";
      DROP TABLE "GatewayDnsRankingRefresh";
      INSERT INTO "Configuration" (id, name, value) VALUES ('legacy-setting', 'instance-name', 'Existing CloudGate');
      INSERT INTO "LogImportHistory" (id, job_name, started_at, status) VALUES ('existing-run', 'cloudflare24HrLogs', CURRENT_TIMESTAMP, 'FAILED');
      INSERT INTO "LogImportHistory" (id, job_name, started_at, status) VALUES ('unknown-run', 'cloudflare24HrLogs', CURRENT_TIMESTAMP, 'SUCCESS');
      INSERT INTO "GatewayLogImportWindow" (accountId, category, windowStart, windowEnd, status, attempts, runId, cycleAt, lastError)
      VALUES ('${'a'.repeat(32)}', 'dns', '2026-12-04T09:00:00.000+00:00', '2026-12-05T09:00:00.000+00:00',
        'SKIPPED', 2, 'existing-run', '2026-12-06T09:00:00.000+00:00', 'Provider fetch failed');
      DROP TABLE "GatewayLogImportAttempt";
      DROP INDEX "LogImportHistory_accountId_started_at_id_idx";
      ALTER TABLE "LogImportHistory" DROP COLUMN "accountId";
      ALTER TABLE "LogImportHistory" DROP COLUMN "trigger";
      ALTER TABLE "LogImportHistory" DROP COLUMN "leaseUntil";
      INSERT INTO "Notification" (id, title, message) VALUES ('existing-notification', 'Saved notification', 'Test');
      INSERT INTO "GatewayNotificationDelivery" (id, accountId, eventKey, channel, recipient, subject, body, updatedAt)
      VALUES ('queued-email', 'account', 'import:old', 'email', 'admin@example.test', 'Old notification', 'Pending body', CURRENT_TIMESTAMP);
      ALTER TABLE "GatewayNotificationDelivery" DROP COLUMN "emailDetails";
      DROP TABLE "CloudflareHTTPLog";
      DROP INDEX "CloudflareDNSLog_sourceAccountId_eventTimeMs_id_idx";
      DROP INDEX "CloudflareDNSLog_eventTimeMs_id_idx";
      ALTER TABLE "CloudflareDNSLog" DROP COLUMN "sourceAccountId";
      ALTER TABLE "CloudflareDNSLog" DROP COLUMN "eventTimeMs";
    `);
    seedTraffic(db, 'CloudflareDNSLog', '2026-12-06T09:00:00.123Z', 'b'.repeat(32));
  });
  run(legacy);
  run(legacy);
  inspect(legacy, db => {
    assert.equal(db.prepare('SELECT value FROM "Configuration" WHERE id = ?').get('legacy-setting').value, 'Existing CloudGate');
    assert.deepEqual(db.prepare('SELECT status, accountId, trigger FROM "LogImportHistory" WHERE id = ?').get('existing-run'),
      { status: 'FAILED', accountId: 'a'.repeat(32), trigger: null });
    assert.equal(db.prepare('SELECT accountId FROM "LogImportHistory" WHERE id = ?').get('unknown-run').accountId, null);
    assert.deepEqual(db.prepare('SELECT runId, status, attempts, reason FROM "GatewayLogImportAttempt"').all(), [
      { runId: 'existing-run', status: 'SKIPPED', attempts: 2, reason: 'Provider fetch failed' },
    ]);
    assert.equal(db.prepare('SELECT title FROM "Notification" WHERE id = ?').get('existing-notification').title, 'Saved notification');
    assert.deepEqual(db.prepare('SELECT body, status, emailDetails FROM "GatewayNotificationDelivery" WHERE id = ?').get('queued-email'), {
      body: 'Pending body', status: 'PENDING', emailDetails: null,
    });
    assert.equal(db.prepare('SELECT count(*) AS count FROM "CloudflareHTTPLog"').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM "GatewayDnsRankingHour"').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM "GatewayDnsRankingRefresh"').get().count, 0);
    assert.ok(db.pragma('index_list(CloudflareHTTPLog)').some(index => index.name === 'CloudflareHTTPLog_sourceAccountId_session_id_idx' && index.partial));
    assert.ok(db.pragma('index_list(CloudflareDNSLog)').some(index => index.name === 'CloudflareDNSLog_sourceAccountId_eventTimeMs_id_idx'));
    assert.deepEqual(db.prepare('SELECT datetime, eventTimeMs, sourceAccountId FROM "CloudflareDNSLog"').get(), {
      datetime: '2026-12-06T09:00:00.123Z', eventTimeMs: Date.parse('2026-12-06T09:00:00.123Z'), sourceAccountId: null,
    });
  });
});

test('adopted portable databases apply future additive migrations once and preserve existing rows', t => {
  const { inspect, run, cwd } = prismaDatabaseFixture(t, [explorerMigration]);
  assert.equal(run().status, 0);
  inspect(db => db.exec('DROP TABLE "_prisma_migrations"; DROP TABLE "GatewayDnsRankingHour"; DROP TABLE "GatewayDnsRankingRefresh";'));
  const name = '20261209000000_test_future_upgrade';
  const migration = path.join(cwd, 'prisma', 'migrations', name);
  mkdirSync(migration);
  writeFileSync(path.join(migration, 'migration.sql'), 'ALTER TABLE "Application" ADD COLUMN "releaseExample" TEXT;\nCREATE TABLE "ReleaseExample" ("id" INTEGER PRIMARY KEY);\n');
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
  }
  inspect(db => {
    assert.deepEqual(db.prepare('SELECT name, "releaseExample" FROM "Application" WHERE id = ?').get('app-1'),
      { name: 'Existing app', releaseExample: null });
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM "ReleaseExample"').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM "_prisma_migrations" WHERE migration_name = ?').get(name).count, 1);
    assert.equal(db.prepare('SELECT value FROM "Configuration" WHERE id = ?').get('config-1').value, 'test-value');
  });
});

test('the DNS-ranking migration preserves managed data and leaves the pre-upgrade SQLite backup recoverable', async t => {
  const { inspect, run, env, cwd } = prismaDatabaseFixture(t, [explorerMigration]);
  const name = '20261209000000_cache_dns_policy_rankings';
  const migration = path.join(cwd, 'prisma', 'migrations', name);
  const pending = path.join(cwd, name);
  renameSync(migration, pending);
  const initial = run();
  assert.equal(initial.status, 0, initial.stderr);
  const readRows = db => ({
    dns: db.prepare('SELECT * FROM "CloudflareDNSLog"').all(),
    config: db.prepare('SELECT * FROM "Configuration"').all(),
    history: db.prepare('SELECT * FROM "LogImportHistory"').all(),
  });
  const rows = inspect(readRows);
  const backupPath = path.join(cwd, 'pre-ranking-upgrade.db');
  const source = new Database(env.DATABASE_URL.slice(5), { readonly: true, fileMustExist: true });
  try { await source.backup(backupPath); } finally { source.close(); }
  renameSync(pending, migration);
  for (let i = 0; i < 2; i++) {
    const migrated = run();
    assert.equal(migrated.status, 0, migrated.stderr);
  }
  inspect(db => {
    assert.deepEqual(readRows(db), rows);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM "_prisma_migrations" WHERE migration_name=?').get(name).count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM "GatewayDnsRankingHour"').get().count, 0);
    assert.equal(db.pragma('quick_check', { simple: true }), 'ok');
  });
  const backup = new Database(backupPath, { readonly: true, fileMustExist: true });
  try {
    assert.deepEqual(readRows(backup), rows);
    assert.equal(backup.prepare('SELECT COUNT(*) AS count FROM "_prisma_migrations" WHERE migration_name=?').get(name).count, 0);
    assert.equal(backup.pragma('quick_check', { simple: true }), 'ok');
  } finally { backup.close(); }
});

test('the Log Explorer migration preserves legacy values and permits distinct events in one session', async t => {
  const { inspect, run, cwd, env } = prismaDatabaseFixture(t, [explorerMigration]);
  const old = run();
  assert.equal(old.status, 0, old.stderr);
  const traffic = ['CloudflareDNSLog', 'CloudflareNetworkLog', 'CloudflareHTTPLog'];
  const columns = inspect(db => traffic.map(table => db.pragma('table_info(' + table + ')').map(column => '"' + column.name + '"').join(', ')));
  const rows = db => traffic.map((table, index) => db.prepare('SELECT ' + columns[index] + ' FROM "' + table + '" ORDER BY id').all());
  const before = inspect(rows);
  const backupPath = path.join(cwd, 'pre-log-explorer.db');
  const source = new Database(env.DATABASE_URL.slice(5), { readonly: true, fileMustExist: true });
  try { await source.backup(backupPath); } finally { source.close(); }
  cpSync(path.join(__dirname, '..', 'prisma', 'migrations', explorerMigration), path.join(cwd, 'prisma', 'migrations', explorerMigration), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
  }
  inspect(db => {
    assert.deepEqual(rows(db), before);
    assert.equal(db.pragma('quick_check', { simple: true }), 'ok');
    const insert = db.prepare('INSERT INTO "CloudflareNetworkLog" (id, datetime, session_id, logSource) VALUES (?, CURRENT_TIMESTAMP, ?, ?)');
    insert.run('new-1', 'shared-session', 'log_explorer');
    insert.run('new-2', 'shared-session', 'log_explorer');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM "CloudflareNetworkLog" WHERE session_id=?').get('shared-session').count, 2);
  });
  const backup = new Database(backupPath, { readonly: true, fileMustExist: true });
  try { assert.deepEqual(rows(backup), before); } finally { backup.close(); }
});

test('range verification migration upgrades an existing Explorer database once', t => {
  const { inspect, run, cwd } = prismaDatabaseFixture(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const migration = path.join(__dirname, '..', 'prisma', 'migrations', verifiedRangeMigration);
  cpSync(migration, path.join(cwd, 'prisma', 'migrations', verifiedRangeMigration), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
  }
  inspect(db => {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM "_prisma_migrations" WHERE migration_name = ?').get(verifiedRangeMigration).n, 1);
    assert.ok(db.pragma('table_info(LogImportHistory)').some(column => column.name === 'rangeStartMs'));
    assert.ok(db.pragma('table_info(GatewayLogExplorerWindow)').some(column => column.name === 'sourceCountEnd'));
    assert.equal(db.prepare('SELECT status FROM "LogImportHistory" WHERE id = ?').get('job-1').status, 'SUCCESS');
  });
});

test('import progress migration preserves existing attempts and adds durable counters', t => {
  const { inspect, run, cwd } = prismaDatabaseFixture(t);
  assert.equal(run().status, 0);
  const rangeMigration = path.join(__dirname, '..', 'prisma', 'migrations', verifiedRangeMigration);
  cpSync(rangeMigration, path.join(cwd, 'prisma', 'migrations', verifiedRangeMigration), { recursive: true });
  assert.equal(run().status, 0);
  inspect(db => {
    db.prepare('INSERT INTO "GatewayLogImportAttempt" (runId, category, windowStart, windowEnd, attempts, status) VALUES (?, ?, ?, ?, ?, ?)')
      .run('job-1', 'dns', '2026-12-06T00:00:00.000Z', '2026-12-07T00:00:00.000Z', 1, 'SUCCESS');
  });
  const migration = path.join(__dirname, '..', 'prisma', 'migrations', progressMigration);
  cpSync(migration, path.join(cwd, 'prisma', 'migrations', progressMigration), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
  }
  inspect(db => {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM "_prisma_migrations" WHERE migration_name = ?').get(progressMigration).n, 1);
    const columns = db.pragma('table_info(GatewayLogImportAttempt)').map(column => column.name);
    for (const column of ['phase', 'cursorAt', 'sourceCountStart', 'sourceCountEnd', 'storedCount', 'fetched', 'inserted', 'duplicates', 'ignored', 'lastActivityAt']) {
      assert.ok(columns.includes(column), column);
    }
    assert.deepEqual(db.prepare('SELECT status, phase, fetched, inserted, duplicates, ignored FROM "GatewayLogImportAttempt" WHERE runId = ? AND category = ?').get('job-1', 'dns'),
      { status: 'SUCCESS', phase: null, fetched: 0, inserted: 0, duplicates: 0, ignored: 0 });
  });
});

test('failed managed migrations roll back both schema changes and history', t => {
  const { inspect, run, upgrade, pending } = prismaDatabaseFixture(t);
  writeFileSync(pending, readFileSync(pending, 'utf8') + '\nSELECT * FROM missing_upgrade_table;\n');
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /startup changes were rolled back/);
  inspect(db => {
    assert.equal(db.prepare('SELECT name FROM "Application" WHERE id = ?').get('app-1').name, 'Existing app');
    const columns = db.pragma('table_info(Application)').map(column => column.name);
    assert.ok(!columns.includes('managedResources') && !columns.includes('deletionProgress'));
    assert.equal(db.prepare('SELECT count(*) AS count FROM "_prisma_migrations" WHERE migration_name = ?').get(upgrade).count, 0);
  });
});

test('analytics readiness upgrade preserves raw records and old publication, queues verified rebuild', async t => {
  const { inspect, run, cwd, env } = prismaDatabaseFixture(t);
  const source = path.join(__dirname, '..', 'prisma', 'migrations');
  for (const name of analyticsMigrations.slice(0, 2)) cpSync(path.join(source, name), path.join(cwd, 'prisma', 'migrations', name), { recursive: true });
  const before = run();
  assert.equal(before.status, 0, before.stderr);
  inspect(db => {
    db.prepare(`INSERT INTO "AnalyticsPartition"(accountId,reportDate,sourceRevision,publishedRevision,status)
      VALUES ('fixture','2026-12-10',3,3,'published')`).run();
    db.prepare(`INSERT INTO "CloudflareNetworkSession"(id,sourceAccountId,eventTimeMs,sourceDatetime,importedAt,sessionId,sessionEndMs,bytesSent,bytesReceived)
      VALUES ('session-fixture','fixture',1,'2026-12-10',CURRENT_TIMESTAMP,'native',1,12,34)`).run();
    db.prepare(`INSERT INTO "AnalyticsDailyCore"(accountId,reportDate,dataset,userKey,deviceKey,emailKey,action,eventCount,uploadBytes,downloadBytes)
      VALUES ('fixture','2026-12-10','sessions','unknown:user','unknown:device','unknown:email','Completed',1,12,34)`).run();
  });
  const backupPath = path.join(cwd, 'pre-readiness.db');
  const live = new Database(env.DATABASE_URL.slice(5), { readonly: true, fileMustExist: true });
  try { await live.backup(backupPath); } finally { live.close(); }
  const name = analyticsMigrations[2];
  cpSync(path.join(source, name), path.join(cwd, 'prisma', 'migrations', name), { recursive: true });
  for (let i=0;i<2;i++) { const result=run(); assert.equal(result.status,0,result.stderr); }
  inspect(db => {
    assert.deepEqual(db.prepare('SELECT bytesSent,bytesReceived FROM CloudflareNetworkSession WHERE id=?').get('session-fixture'), { bytesSent:12,bytesReceived:34 });
    assert.deepEqual(db.prepare('SELECT sourceRevision,publishedRevision,status FROM AnalyticsPartition WHERE accountId=?').get('fixture'), { sourceRevision:4,publishedRevision:3,status:'dirty' });
    assert.deepEqual(db.prepare('SELECT uploadBytes,downloadBytes FROM AnalyticsDailyCore WHERE accountId=?').get('fixture'), { uploadBytes:12,downloadBytes:34 });
    assert.equal(db.prepare('SELECT COUNT(*) n FROM AnalyticsApplicationMapping').get().n,0);
    assert.equal(db.pragma('quick_check',{simple:true}),'ok');
  });
  const backup=new Database(backupPath,{readonly:true,fileMustExist:true});
  try{assert.equal(backup.prepare('SELECT sourceRevision FROM AnalyticsPartition WHERE accountId=?').get('fixture').sourceRevision,3);assert.equal(backup.pragma('quick_check',{simple:true}),'ok');}finally{backup.close();}
});

test('an unresolved Prisma migration stops startup without changing existing records', t => {
  const { inspect, run, upgrade } = prismaDatabaseFixture(t);
  inspect(db => db.prepare('INSERT INTO "_prisma_migrations" (id, checksum, migration_name) VALUES (?, ?, ?)').run('failed', 'test-checksum', upgrade));
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Resolve the unfinished Prisma migration/);
  inspect(db => {
    assert.equal(db.prepare('SELECT name FROM "Application" WHERE id = ?').get('app-1').name, 'Existing app');
    assert.ok(!db.pragma('table_info(Application)').some(column => column.name === 'managedResources'));
  });
});
