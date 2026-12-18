/* eslint-disable @typescript-eslint/no-require-imports -- Standalone disposable SQLite benchmark. */
const { mkdtempSync, rmSync, statfsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve, sep, basename } = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const Database = require('better-sqlite3');

const sourcePath = process.argv[2];
const dense = sourcePath === '--synthetic-dense';
const synthetic = sourcePath === '--synthetic' || dense ? Number(process.argv[3]) : null;
if (!sourcePath || (synthetic !== null && (!Number.isInteger(synthetic) || synthetic < 1 || synthetic > 20_000_000))) {
  console.error('Usage: node scripts/benchmark-background-analytics.js <existing-sqlite-file> | --synthetic <1..20000000> | --synthetic-dense <1..20000000>');
  process.exitCode = 2;
} else {
  const directory = mkdtempSync(join(tmpdir(), 'cloudgate-analytics-bench-'));
  const target = join(directory, 'benchmark.db');
  const root = resolve(__dirname, '..');
  const account = process.argv[3];
  async function run() {
    if (synthetic !== null) {
      const free = statfsSync(directory, { bigint: true });
      if (free.bavail * free.bsize < BigInt(synthetic) * 2_500n + 536_870_912n) {
        throw new Error('The benchmark volume has insufficient space for synthetic rows and aggregates.');
      }
    } else {
      const source = new Database(resolve(sourcePath), { readonly: true, fileMustExist: true });
      try { await source.backup(target); } finally { source.close(); }
    }
    const init = spawnSync(process.execPath, [join(root, 'scripts', 'init-sqlite.js')], {
      cwd: root, env: { ...process.env, DATABASE_URL: 'file:' + target }, encoding: 'utf8', timeout: 120000,
    });
    if (init.status !== 0) throw new Error(init.stderr || 'Disposable migration failed.');
    const db = new Database(target);
    let selected;
    let dates;
    let sourceBytes;
    try {
      if (synthetic !== null) {
        selected = 'a'.repeat(32);
        const start = Date.now() - (dense ? 2 : 360) * 86_400_000;
        const span = (dense ? 1 : 359) * 86_400_000;
        const insert = db.prepare(`WITH RECURSIVE seq(n) AS (SELECT ? UNION ALL SELECT n+1 FROM seq WHERE n+1<?)
          INSERT INTO CloudflareDNSLog
            (id,sourceAccountId,eventTimeMs,datetime,query,query_id,decision,blocked,user_id,device_id,email,policy_uuid)
          SELECT printf('synthetic-%08x',n), ?, ? + CAST(n * ? / ? AS INTEGER),
            strftime('%Y-%m-%dT%H:%M:%fZ', (? + CAST(n * ? / ? AS INTEGER))/1000.0, 'unixepoch'),
            'host-' || (n % 250) || '.domain-' || (n % 2000) || '.example.test',
            printf('query-%08x',n), CASE WHEN n%11=0 THEN 'blockedRule' ELSE 'allowedRule' END,
            CASE WHEN n%11=0 THEN 1 ELSE 0 END,
            'user-' || ((n%120)%35), 'device-' || (n%120),
            'member-' || ((n%120)%35) || '@example.test',
            'policy-' || (n%40)
          FROM seq`);
        for (let from = 0; from < synthetic; from += 50_000) {
          insert.run(from, Math.min(from + 50_000, synthetic), selected, start, span, synthetic,
            start, span, synthetic);
          if (from && from % 1_000_000 === 0) console.log(`Seeded ${from} of ${synthetic} synthetic DNS events.`);
        }
      }
      selected = selected ?? account ?? db.prepare(`SELECT sourceAccountId id FROM CloudflareDNSLog
        WHERE sourceAccountId IS NOT NULL LIMIT 1`).get()?.id;
      if (!selected || !/^[0-9a-f]{32}$/i.test(selected)) throw new Error('Supply an account ID with existing records.');
      dates = db.prepare(`SELECT DISTINCT date((eventTimeMs + 19800000) / 1000, 'unixepoch') day
        FROM CloudflareDNSLog WHERE sourceAccountId = ? AND eventTimeMs IS NOT NULL ORDER BY day`).all(selected).map(row => row.day);
      const token = 'analytics-benchmark';
      db.prepare(`INSERT INTO AnalyticsState (accountId,leaseToken,leaseUntilMs) VALUES (?,?,?)
        ON CONFLICT (accountId) DO UPDATE SET leaseToken = excluded.leaseToken, leaseUntilMs = excluded.leaseUntilMs`)
        .run(selected, token, Date.now() + 3600000);
      const enqueue = db.prepare(`INSERT INTO AnalyticsPartition (accountId,reportDate,sourceRevision,status) VALUES (?,?,1,'dirty')
        ON CONFLICT (accountId,reportDate) DO UPDATE SET sourceRevision = sourceRevision + 1, status = 'dirty'`);
      for (const date of dates) enqueue.run(selected, date);
      sourceBytes = db.pragma('page_count', { simple: true }) * db.pragma('page_size', { simple: true });
    } finally { db.close(); }
    process.env.TS_NODE_PROJECT = join(root, 'tsconfig.server.json');
    require('ts-node/register/transpile-only');
    const { buildAnalyticsDate } = require('../server/backend/analytics/analytics-worker.ts');
    const results = [];
    for (const date of dates) {
      const start = performance.now();
      const outcome = buildAnalyticsDate(target, selected, date, 'analytics-benchmark');
      results.push({ date, status: outcome.status, milliseconds: Math.round(performance.now() - start),
        coreRows: outcome.coreRows, dimensionRows: outcome.dimensionRows });
      if (outcome.status !== 'published') throw new Error(`Failed to publish ${date}: ${outcome.status}`);
    }
    const exactDb = new Database(target, { readonly: true, fileMustExist: true });
    let exact24h;
    try {
      exactDb.defaultSafeIntegers(true);
      const lastMs = exactDb.prepare('SELECT MAX(eventTimeMs) ms FROM CloudflareDNSLog WHERE sourceAccountId = ?').get(selected).ms;
      const through = lastMs + 1n;
      const from = through - 86_400_000n;
      const started = performance.now();
      const preview = buildAnalyticsDate(target, selected, dates[dates.length - 1], '', {
        start: from, end: through, kind: 'domain', dataset: 'dns',
      });
      if (preview.status !== 'preview') throw new Error('Exact 24-hour preview failed.');
      const expected = exactDb.prepare(`SELECT COUNT(*) n FROM CloudflareDNSLog WHERE sourceAccountId = ?
        AND eventTimeMs >= ? AND eventTimeMs < ?`).get(selected, from, through).n;
      const counted = preview.core.filter(row => row.key[2] === 'dns').reduce((sum, row) => sum + row.sum.events, 0n);
      if (expected !== counted) throw new Error(`Exact 24-hour count mismatch: ${expected} versus ${counted}`);
      exact24h = { rawEvents: expected.toString(), aggregateEvents: counted.toString(),
        milliseconds: Math.round((performance.now() - started) * 100) / 100,
        dimensionRows: preview.dimension.length };
    } finally { exactDb.close(); }
    const verified = new Database(target, { readonly: true, fileMustExist: true });
    let summary;
    try {
      const raw = verified.prepare('SELECT count(*) n FROM CloudflareDNSLog WHERE sourceAccountId = ?').get(selected).n;
      const derived = verified.prepare(`SELECT sum(eventCount) n FROM AnalyticsDailyCore WHERE accountId = ? AND dataset = 'dns'`).get(selected).n ?? 0;
      if (raw !== derived) throw new Error(`DNS reconciliation failed: ${raw} versus ${derived}`);
      const buildTimes = results.map(row => row.milliseconds).sort((a, b) => a - b);
      summary = { source: synthetic !== null ? `synthetic ${synthetic} DNS events${dense ? ' in one day' : ''}` : resolve(sourcePath),
        disposableDays: dates.length, dnsRaw: raw, dnsDerived: derived,
        builds: results.length <= 30 ? results : {
          dates: results.length, totalMilliseconds: buildTimes.reduce((sum, value) => sum + value, 0),
          p50Milliseconds: buildTimes[Math.ceil(buildTimes.length * 0.5) - 1],
          p95Milliseconds: buildTimes[Math.ceil(buildTimes.length * 0.95) - 1],
          maximumMilliseconds: buildTimes[buildTimes.length - 1],
          totalCoreRows: results.reduce((sum, row) => sum + row.coreRows, 0),
          totalDimensionRows: results.reduce((sum, row) => sum + row.dimensionRows, 0),
        },
        sourceBytes, databaseBytes: verified.pragma('page_count', { simple: true }) * verified.pragma('page_size', { simple: true }),
        integrity: verified.pragma('quick_check', { simple: true }), exact24h };
    } finally { verified.close(); }
    process.env.DATABASE_URL = 'file:' + target;
    const { PrismaService } = require('../server/backend/prisma.service.ts');
    const { queryBackgroundAnalytics } = require('../server/backend/analytics/analytics-query.ts');
    const { queryExactBackgroundAnalytics } = require('../server/backend/analytics/analytics-exact-query.ts');
    const { reportBounds } = require('../server/backend/analytics/analytics-dirty.ts');
    const prisma = new PrismaService();
    try {
      await prisma.$connect();
      const querySamplesMs = [];
      for (let index = 0; index < 5; index++) {
        const start = performance.now();
        const result = await queryBackgroundAnalytics(prisma, selected, {
          start: dates[0], end: dates[dates.length - 1], kind: 'domain', dataset: 'dns', limit: '10',
        });
        if (result.publishedDays !== dates.length) throw new Error('Benchmark query did not see all published dates.');
        querySamplesMs.push(Math.round((performance.now() - start) * 100) / 100);
      }
      summary.querySamplesMs = querySamplesMs;
      if (dates.length > 2) {
        const from = reportBounds(dates[0]).start + 3_600_000n;
        const through = reportBounds(dates[dates.length - 1]).start + 3_600_000n;
        const samples = [];
        for (let index = 0; index < 2; index++) {
          const start = performance.now();
          const result = await queryExactBackgroundAnalytics(prisma, selected, {
            startAt: new Date(Number(from)).toISOString(), endAt: new Date(Number(through)).toISOString(),
            kind: 'domain', dataset: 'dns', limit: '10',
          });
          const expectedDb = new Database(target, { readonly: true, fileMustExist: true });
          try {
            expectedDb.defaultSafeIntegers(true);
            const expected = expectedDb.prepare(`SELECT COUNT(*) n FROM CloudflareDNSLog WHERE sourceAccountId = ?
              AND eventTimeMs >= ? AND eventTimeMs < ?`).get(selected, from, through).n;
            const actual = result.totals.filter(row => row.dataset === 'dns')
              .reduce((sum, row) => sum + BigInt(row.events), 0n);
            if (actual !== expected) throw new Error(`Exact long-range count mismatch: ${expected} versus ${actual}`);
            samples.push({ milliseconds: Math.round((performance.now() - start) * 100) / 100,
              rawEvents: expected.toString(), aggregateEvents: actual.toString() });
          } finally { expectedDb.close(); }
        }
        summary.exactLongRangeSamples = samples;
      }
    } finally { await prisma.$disconnect(); }
      console.log(JSON.stringify(summary, null, 2));
  }
  run().catch(error => { console.error(error); process.exitCode = 1; })
    .finally(() => {
      if (!resolve(directory).startsWith(resolve(tmpdir()) + sep) || !basename(directory).startsWith('cloudgate-analytics-bench-')) {
        throw new Error('Refusing to remove a benchmark directory outside the task temp folder.');
      }
      rmSync(directory, { recursive: true, force: true });
    });
}
