/* eslint-disable @typescript-eslint/no-require-imports -- Standalone benchmark entry point. */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { cpSync, mkdirSync, mkdtempSync, rmSync, statfsSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const root = path.join(__dirname, '..');
process.env.TS_NODE_PROJECT = path.join(root, 'tsconfig.server.json');
require('ts-node/register/transpile-only');
const { GatewayExplorerImport } = require('../server/backend/cron/log-explorer-import');
const { explorerDatasets, explorerIso, nanosecondsPerMs } = require('../server/backend/cloudflare/log-explorer');
const { PrismaService } = require('../server/backend/prisma.service');
const { NotificationsService } = require('../server/backend/notifications/notifications.service');

const dailyMs = 86_400_000;
const accountId = '90d23aaa33bc4d00ba9a2a68c5e0e381';
const legacyTables = ['CloudflareDNSLog', 'CloudflareNetworkLog', 'CloudflareHTTPLog'];

function localSnapshot(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return legacyTables.map(table => {
      const cols = db.pragma('table_info(' + table + ')').map(column => column.name);
      return { table, rows: db.prepare('SELECT count(*) AS rows FROM "' + table + '"').get().rows,
        sample: db.prepare('SELECT ' + cols.filter(name => ['id', 'datetime', 'eventTimeMs'].includes(name)).join(', ') +
          ' FROM "' + table + '" ORDER BY id LIMIT 50').all() };
    });
  } finally {
    db.close();
  }
}

function seedLegacy(folder, file, count) {
  const capacity = statfsSync(folder, { bigint: true });
  assert.ok(capacity.bavail * capacity.bsize > 300n * BigInt(count) + 512n * 1024n ** 2n,
    'The benchmark volume has insufficient space for the synthetic history.');
  const scripts = path.join(folder, 'scripts');
  mkdirSync(scripts);
  cpSync(path.join(root, 'scripts', 'init-sqlite.js'), path.join(scripts, 'init-sqlite.js'));
  cpSync(path.join(root, 'prisma', 'migrations'), path.join(folder, 'prisma', 'migrations'), {
    recursive: true, filter: name => path.basename(name) !== '20261211000000_ingest_log_explorer',
  });
  const init = spawnSync(process.execPath, [path.join(scripts, 'init-sqlite.js')], { cwd: folder, encoding: 'utf8',
    env: { ...process.env, NODE_PATH: path.join(root, 'node_modules'), DATABASE_URL: 'file:' + file, NODE_OPTIONS: '' } });
  assert.equal(init.status, 0, init.stderr);
  const db = new Database(file);
  try {
    const columns = db.pragma('table_info(CloudflareDNSLog)');
    const legacyAccount = 'c'.repeat(32);
    const start = Date.now() - 360 * dailyMs;
    const sample = {
      id: "printf('history-%08x', n)", query_id: "printf('question-%08x', n)",
      eventTimeMs: start + ' + n * 1750', datetime: "strftime('%Y-%m-%dT%H:%M:%fZ', (" + start + " + n * 1750) / 1000.0, 'unixepoch')",
      sourceAccountId: "'" + legacyAccount + "'", tenant_configuration_account_id: "'" + legacyAccount + "'",
      query: "'historical.example.test'", query_type: "'A'", decision: "'allowedRule'", email: "'history@example.test'",
    };
    const insert = db.prepare("WITH RECURSIVE seq(n) AS (SELECT ? UNION ALL SELECT n + 1 FROM seq WHERE n + 1 < ?) " +
      'INSERT INTO "CloudflareDNSLog" (' + columns.map(column => '"' + column.name + '"').join(', ') + ') SELECT ' +
      columns.map(column => sample[column.name] ?? (!column.notnull ? 'NULL' :
        column.type.startsWith('JSON') ? "'[]'" : ['INTEGER', 'BOOLEAN', 'BIGINT'].includes(column.type) ? '0' : "''")).join(', ') +
      ' FROM seq');
    for (let from = 0; from < count; from += 50_000) {
      insert.run(from, Math.min(count, from + 50_000));
      if (from && from % 2_000_000 === 0) console.log('Seeded ' + from + ' historical DNS rows.');
    }
  } finally {
    db.close();
  }
}

async function main() {
  const count = Number(process.argv[2] ?? '46000');
  assert.ok(Number.isInteger(count) && count >= 1 && count <= 100_000, 'Use a DNS row count from 1 to 100000.');
  const legacy = process.argv[3];
  const synthetic = legacy === '--synthetic-history' ? Number(process.argv[4]) : null;
  if (synthetic !== null) assert.ok(Number.isInteger(synthetic) && synthetic > 0 && synthetic <= 20_000_000,
    'Use a synthetic history size from 1 to 20000000.');
  const folder = mkdtempSync(path.join(tmpdir(), 'cloudgate-explorer-benchmark-'));
  const file = path.join(folder, 'benchmark.db');
  let prisma;
  try {
    let before;
    if (synthetic !== null) {
      seedLegacy(folder, file, synthetic);
      before = localSnapshot(file);
    } else if (legacy) {
      const source = new Database(path.resolve(legacy), { readonly: true, fileMustExist: true });
      try { await source.backup(file); } finally { source.close(); }
      before = localSnapshot(file);
    }
    process.env.DATABASE_URL = 'file:' + file;
    const startMigration = performance.now();
    const initialized = spawnSync(process.execPath, ['scripts/init-sqlite.js'], {
      cwd: root, env: { ...process.env, NODE_OPTIONS: '' }, encoding: 'utf8', timeout: 180_000,
    });
    assert.ifError(initialized.error);
    assert.equal(initialized.status, 0, initialized.stderr);
    const startupMs = Math.round(performance.now() - startMigration);
    if (before) assert.deepEqual(localSnapshot(file), before);
    const baseline = statSync(file).size;

    prisma = new PrismaService();
    const end = Math.floor(Date.now() / 60_000) * 60_000;
    const from = end - dailyMs;
    const sizes = { dns: count, network: Math.ceil(count / 8), http: Math.ceil(count / 10), sessions: Math.ceil(count / 8) };
    const datasets = Object.fromEntries(Object.entries(explorerDatasets).map(([category, spec]) => [
      category, { category, name: spec.name, timestamp: category === 'sessions' ? 'sessionendtime' : 'datetime',
        fields: spec.fields.toLowerCase().split(' '), unavailable: [], createdAtMs: from },
    ]));
    const rowTime = (index, category) => from + Math.floor(index * dailyMs / sizes[category] / 1000) * 1000;
    function firstAt(category, time) {
      let left = 0;
      let right = sizes[category];
      while (left < right) {
        const middle = (left + right) >> 1;
        if (rowTime(middle, category) < time) left = middle + 1;
        else right = middle;
      }
      return left;
    }
    const bounds = ({ category }, interval) => [
      firstAt(category, Number(interval.from / nanosecondsPerMs)),
      firstAt(category, Number(interval.to / nanosecondsPerMs)),
    ];
    const sample = (category, index) => {
      const datetime = explorerIso(BigInt(rowTime(index, category)) * nanosecondsPerMs);
      const id = 'bench-' + index;
      if (category === 'dns') return { datetime, queryid: id, queryname: 'host' + index % 300 + '.example.test',
        resolverdecision: index % 5 === 0 ? 'blockedRule' : 'allowedRule', policyid: 'policy-' + index % 200,
        querycategoryids: [5, 7], querytype: 1, responsetimems: 24, isresponsecached: true };
      if (category === 'network') return { datetime, sessionid: id, action: 'allow', destinationip: '192.0.2.1', destinationport: 443, applicationids: [1] };
      if (category === 'http') return { datetime, requestid: id, sessionid: id, action: 'allow',
        httphost: 'example.test', url: 'https://example.test/resource?page=1', httpmethod: 'GET', httpstatuscode: 200, applicationids: [1] };
      return { sessionid: id, sessionendtime: datetime, sessionstarttime: new Date(Date.parse(datetime) - 2000).toISOString(),
        bytessent: 8192, bytesreceived: 1_048_576, protocol: 'TCP', originip: '192.0.2.1' };
    };
    let queryCount = 0;
    const client = {
      accountId, dataset: async category => datasets[category],
      count: async (dataset, interval) => {
        queryCount += 1;
        const [start, end] = bounds(dataset, interval);
        return end - start;
      },
      read: async (dataset, interval, limit) => {
        queryCount += 1;
        const [start, end] = bounds(dataset, interval);
        return Array.from({ length: Math.min(end - start, limit) }, (_, i) => sample(dataset.category, start + i));
      },
    };
    const cloudflare = { getConfiguredAccountId: async () => accountId, createLogExplorerClient: async () => client };
    const importer = new GatewayExplorerImport(prisma, cloudflare, new NotificationsService(prisma));
    const [hours, minutes] = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    }).format(new Date(end)).split(':');
    const started = performance.now();
    const result = await importer.run(new Date(end), Number(minutes) + ' ' + Number(hours) + ' * * *', 'scheduled', 'benchmark-primary');
    assert.equal(result.status, 'success', result.message);
    const ingestMs = Math.round(performance.now() - started);
    const observed = {
      dns: await prisma.cloudflareDNSLog.count({ where: { sourceAccountId: accountId } }),
      network: await prisma.cloudflareNetworkLog.count({ where: { sourceAccountId: accountId } }),
      http: await prisma.cloudflareHTTPLog.count({ where: { sourceAccountId: accountId } }),
      sessions: await prisma.cloudflareNetworkSession.count({ where: { sourceAccountId: accountId } }),
    };
    assert.deepEqual(observed, sizes);
    console.log(JSON.stringify({
      historicalRows: Object.fromEntries((before ?? []).map(item => [item.table, item.rows])),
      startupMs, inserted: observed, mockQueries: queryCount, ingestMs, additionalFileBytes: statSync(file).size - baseline,
    }, null, 2));
  } finally {
    await prisma?.$disconnect();
    rmSync(folder, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
