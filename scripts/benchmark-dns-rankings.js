/* eslint-disable @typescript-eslint/no-require-imports -- Opt-in Node benchmark. */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { monitorEventLoopDelay, performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { parseArgs } = require('node:util');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
process.env.TS_NODE_PROJECT = path.join(root, 'tsconfig.server.json');
require('ts-node/register/transpile-only');
const { PrismaService } = require('../server/backend/prisma.service');
const { readDnsPolicyRanking, readRawDnsPolicyRanking, refreshDnsPolicyRankings } = require('../server/backend/logs/gateway-dns-ranking');

const dayMs = 86_400_000;
const accountId = 'a'.repeat(32);

function seed(db, rows, end) {
  const columns = db.pragma('table_info(CloudflareDNSLog)');
  const width = Math.min(365, Math.max(4, Math.ceil(rows / 46_500))) * dayMs;
  const insert = db.prepare(`INSERT INTO "CloudflareDNSLog" (${columns.map(({ name }) => `"${name}"`).join(',')})
    VALUES (${columns.map(() => '?').join(',')})`);
  const setRows = db.transaction((from, to) => {
    for (let i = from; i < to; i++) {
      const hash = Math.imul(i + 1, 0x9e3779b1) >>> 0;
      const id = `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
      const blocked = hash % 100 < 8;
      const policy = hash % 100 < 55 ? hash % 8 : hash % 40;
      const domain = hash % 100 < 75 ? hash % 300 : hash % 24_000;
      const time = end - width + Math.floor(i * width / rows);
      const sample = {
        id, query_id: `dns-${id}`, sourceAccountId: accountId, tenant_configuration_account_id: accountId,
        eventTimeMs: time, datetime: new Date(time).toISOString(), query: `service-${domain % 17}.domain-${domain}.example.test`,
        query_type: 'A', protocol: 'https', source_ip: `192.0.2.${hash % 200 + 1}`, destination_ip: '203.0.113.15', destination_port: 443,
        policy_uuid: `01234567-0123-4abc-8123-${policy.toString(16).padStart(12, '0')}`,
        location_uuid: '00000000-0000-4000-8000-111111111111', decision: blocked ? 'blockedRule' : 'allowedRule', blocked: Number(blocked),
        device_id: `00000000-0000-4000-8077-${(hash % 120).toString(16).padStart(12, '0')}`,
        user_id: `00000000-0000-4000-8088-${(hash % 35).toString(16).padStart(12, '0')}`, email: `user-${hash % 35}@example.test`,
        registration_id: '00000000-0000-4000-8000-222222222222', src_country: 'IN', src_country_code: 'IN', src_continent_code: 'AS',
        query_category_ids: '[3,4,5]', rdata: '["192.0.2.14","192.0.2.15"]', resolved_ips: '["192.0.2.14","192.0.2.15"]',
        cnames: '["example-cache.example.test"]',
      };
      insert.run(...columns.map(({ name, type }) => sample[name] ??
        (type.startsWith('JSON') ? '[]' : ['INTEGER', 'BOOLEAN', 'BIGINT'].includes(type) ? 0 : '')));
    }
  });
  for (let from = 0; from < rows; from += 5_000) {
    if (from > 0 && from % 1_000_000 === 0) console.log(`Generated ${from.toLocaleString('en-US')} of ${rows.toLocaleString('en-US')} synthetic records.`);
    setRows(from, Math.min(from + 5_000, rows));
  }
}

async function timing(read, repeats) {
  const samples = [];
  let result;
  for (let i = 0; i < repeats; i++) {
    const start = performance.now();
    result = await read();
    samples.push(performance.now() - start);
    await delay(1);
  }
  const warm = samples.slice(1).sort((a, b) => a - b);
  const percentile = p => +warm[Math.ceil(p * warm.length) - 1].toFixed(2);
  return { result, ms: { first: +samples[0].toFixed(2), p50: percentile(0.5), p95: percentile(0.95) } };
}

async function main() {
  const { values } = parseArgs({ options: {
    rows: { type: 'string', default: '160000' }, repeats: { type: 'string', default: '6' }, 'temp-root': { type: 'string', default: os.tmpdir() },
  } });
  const rows = Number(values.rows);
  const repeats = Number(values.repeats);
  if (!Number.isInteger(rows) || rows < 1 || rows > 20_000_000 || !Number.isInteger(repeats) || repeats < 3 || repeats > 50) {
    throw new Error('Choose 1–20,000,000 rows and 3–50 repetitions.');
  }
  const volume = fs.realpathSync(values['temp-root']);
  const capacity = fs.statfsSync(volume, { bigint: true });
  if (capacity.bavail * capacity.bsize < BigInt(rows) * 2_500n + 536_870_912n) {
    throw new Error('The benchmark volume has insufficient free space for the generated database and workspace.');
  }
  const directory = fs.mkdtempSync(path.join(volume, 'cloudgate-rank-benchmark-'));
  const file = path.join(directory, 'synthetic.db');
  const env = { ...process.env, DATABASE_URL: 'file:' + file, NODE_OPTIONS: '' };
  process.env.DATABASE_URL = env.DATABASE_URL;
  let db;
  let prisma;
  const eventLoop = monitorEventLoopDelay({ resolution: 10 });
  try {
    execFileSync(process.execPath, [path.join(__dirname, 'init-sqlite.js')], { cwd: root, env, windowsHide: true });
    db = new Database(file, { fileMustExist: true });
    const version = db.prepare('SELECT sqlite_version() AS version').get().version;
    const journalMode = db.pragma('journal_mode', { simple: true });
    const seedStart = performance.now();
    seed(db, rows, Date.now());
    db.close();
    const seedMs = Math.round(performance.now() - seedStart);
    const bytesBefore = fs.statSync(file).size;
    console.log(JSON.stringify({ rows, repeats, seedMs, bytesBefore, sqlite: version, journalMode, node: process.version,
      platform: `${os.platform()} ${os.arch()}`, cpu: os.cpus()[0]?.model, ramBytes: os.totalmem() }));

    prisma = new PrismaService();
    await prisma.$connect();
    eventLoop.enable();
    const cpuStart = process.cpuUsage();
    const refreshStart = performance.now();
    const slot = new Date();
    assert.equal(await refreshDnsPolicyRankings(prisma, accountId, slot, () => false), 'refreshed');
    const initialRefreshMs = Math.round(performance.now() - refreshStart);
    const laterRefreshStart = performance.now();
    assert.equal(await refreshDnsPolicyRankings(prisma, accountId, new Date(slot.getTime() + 1), () => false), 'refreshed');
    const repeatRefreshMs = Math.round(performance.now() - laterRefreshStart);
    const state = await prisma.gatewayDnsRankingRefresh.findUniqueOrThrow({ where: { accountId } });
    const snapshots = JSON.parse(state.snapshots);

    console.log(JSON.stringify({ initialRefreshMs, repeatRefreshMs, bytesAfter: fs.statSync(file).size }));
    for (const { days, start, end } of snapshots) {
      const direct = { days, start, end };
      const shifted = { days, start: start + 900_000, end: end + 900_000 };
      const raw = await timing(() => readRawDnsPolicyRanking(prisma, accountId, direct), repeats);
      const cached = await timing(() => readDnsPolicyRanking(prisma, accountId, direct), repeats);
      const rolled = await timing(() => readDnsPolicyRanking(prisma, accountId, shifted), repeats);
      assert.deepEqual(cached.result, raw.result);
      assert.deepEqual(rolled.result, await readRawDnsPolicyRanking(prisma, accountId, shifted));
      console.log(JSON.stringify({ days, rawMs: raw.ms, presetMs: cached.ms, rollingMs: rolled.ms }));
    }
    console.log(JSON.stringify({ cpuMicros: process.cpuUsage(cpuStart), peakRssKiB: process.resourceUsage().maxRSS,
      eventLoopP95Ms: +(eventLoop.percentile(95) / 1e6).toFixed(2), eventLoopMaxMs: +(eventLoop.max / 1e6).toFixed(2) }));
  } finally {
    eventLoop.disable();
    if (prisma) await prisma.$disconnect();
    if (db?.open) db.close();
    for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true });
    fs.rmdirSync(directory);
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
