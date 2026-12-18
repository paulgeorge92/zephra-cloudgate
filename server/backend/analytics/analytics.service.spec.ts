import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { PrismaService } from '../prisma.service';
import { AnalyticsService } from './analytics.service';
import { queryBackgroundAnalytics } from './analytics-query';
import { queryExactBackgroundAnalytics } from './analytics-exact-query';
import { reportBounds } from './analytics-dirty';
import { refreshAnalyticsObservations } from './analytics-observations';
import { buildAnalyticsDate } from './analytics-worker';

test('exact multi-day rankings merge interior candidates with both partial boundaries', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cloudgate-analytics-exact-'));
  const file = join(directory, 'analytics.db');
  const previousUrl = process.env.DATABASE_URL;
  const account = 'c'.repeat(32);
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const dates = [3, 2, 1].map(days => new Date(Date.parse(today + 'T00:00:00Z') - days * 86_400_000)
    .toISOString().slice(0, 10));
  let prisma: PrismaService | undefined;
  try {
    const init = spawnSync(process.execPath, [resolve('scripts/init-sqlite.js')], {
      cwd: resolve('.'), env: { ...process.env, DATABASE_URL: 'file:' + file }, encoding: 'utf8',
    });
    assert.equal(init.status, 0, init.stderr);
    const db = new Database(file);
    try {
      db.prepare(`INSERT INTO AnalyticsState (accountId,leaseToken,leaseUntilMs) VALUES (?,?,?)`)
        .run(account, 'exact-test', Date.now() + 60_000);
      const partition = db.prepare(`INSERT INTO AnalyticsPartition (accountId,reportDate,sourceRevision,status)
        VALUES (?,?,1,'dirty')`);
      const event = db.prepare(`INSERT INTO CloudflareDNSLog
        (id,sourceAccountId,eventTimeMs,datetime,query,decision,user_id,device_id)
        VALUES (?,?,?,?,?,'allowedRule','member-1','device-1')`);
      for (const date of dates) partition.run(account, date);
      let id = 0;
      const add = (date: string, host: string, minute: number) => {
        const at = reportBounds(date).start + BigInt(minute * 60_000);
        event.run(`exact-${++id}`, account, at, new Date(Number(at)).toISOString(), host);
      };
      add(dates[0], 'edge.example.com', 60);
      for (let n = 0; n < 4; n++) add(dates[1], 'middle.example.com', 60 + n);
      for (let n = 0; n < 3; n++) add(dates[1], 'edge.example.com', 120 + n);
      add(dates[2], 'edge.example.com', 60);
    } finally { db.close(); }
    for (const date of dates) assert.equal(buildAnalyticsDate(file, account, date, 'exact-test').status, 'published');
    process.env.DATABASE_URL = 'file:' + file;
    prisma = new PrismaService();
    await prisma.$connect();
    const result = await queryExactBackgroundAnalytics(prisma, account, {
      startAt: new Date(Number(reportBounds(dates[0]).start + 30n * 60_000n)).toISOString(),
      endAt: new Date(Number(reportBounds(dates[2]).start + 90n * 60_000n)).toISOString(),
      kind: 'host', dataset: 'dns', limit: '1',
    });
    assert.equal(result.totals.find(row => row.dataset === 'dns')?.events, '9');
    assert.equal(result.ranking.entries[0].dimensionKey, 'edge.example.com');
    assert.equal(result.ranking.entries[0].events, '5');
    assert.equal(result.activeUsers, 1);
    assert.equal(result.series.entries.reduce((sum, row) => sum + BigInt(row.events), 0n), 9n);
  } finally {
    await prisma?.$disconnect();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    rmSync(directory, { recursive: true, force: true });
  }
});

test('initial backfill publishes a retained date and serves a filtered aggregate', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cloudgate-analytics-service-'));
  const file = join(directory, 'analytics.db');
  const previousUrl = process.env.DATABASE_URL;
  const account = 'a'.repeat(32);
  const date = new Date(Date.now() + 330 * 60_000 - 86_400_000).toISOString().slice(0, 10);
  const at = reportBounds(date).start + 3_600_000n;
  let prisma: PrismaService | undefined;
  try {
    const init = spawnSync(process.execPath, [resolve('scripts/init-sqlite.js')], {
      cwd: resolve('.'), env: { ...process.env, DATABASE_URL: 'file:' + file }, encoding: 'utf8',
    });
    assert.equal(init.status, 0, init.stderr);
    const db = new Database(file);
    try {
      db.prepare(`INSERT INTO CloudflareDNSLog
        (id,sourceAccountId,eventTimeMs,datetime,query,decision,email,user_id,device_id,response_time_ms)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run('dns-1', account, at, new Date(Number(at)).toISOString(),
        'photos.example.com', 'blockedRule', 'member@example.com', 'member-1', 'device-1', 15);
      db.prepare(`INSERT INTO CloudflareNetworkSession
        (id,sourceAccountId,eventTimeMs,sourceDatetime,importedAt,sessionId,sessionEndMs,userId,deviceId,email,bytesSent,bytesReceived)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('session-1', account, at, new Date(Number(at)).toISOString(),
        new Date().toISOString(), 'session-1', at, 'member-1', 'device-1', 'member@example.com', 9007199254740993n, 0);
    } finally { db.close(); }
    process.env.DATABASE_URL = 'file:' + file;
    prisma = new PrismaService();
    await prisma.$connect();
    const service = new AnalyticsService(prisma, { getConfiguredAccountId: async () => account } as never);
    await (service as unknown as { process(): Promise<void> }).process();
    const partition = await prisma.analyticsPartition.findUniqueOrThrow({
      where: { accountId_reportDate: { accountId: account, reportDate: date } },
    });
    assert.equal(partition.status, 'published');
    const result = await queryBackgroundAnalytics(prisma, account, { start: date, end: date,
      email: 'member@example.com', kind: 'domain', dataset: 'dns' });
    assert.equal(result.publishedDays, 1);
    assert.equal(result.totals[0].events, '1');
    assert.equal(result.totals[0].blocked, '1');
    assert.equal(result.totals.find(row => row.dataset === 'sessions')?.uploadBytes, '9007199254740993');
    assert.equal(result.totals.find(row => row.dataset === 'sessions')?.downloadKnown, '1');
    assert.equal(result.ranking.entries[0].dimensionKey, 'example.com');
    assert.equal(result.measurements[0].sampleSum, '15');
    const exact = await queryExactBackgroundAnalytics(prisma, account, {
      startAt: new Date(Number(at)).toISOString(), endAt: new Date(Number(at + 1n)).toISOString(),
      email: 'member@example.com', kind: 'domain', dataset: 'dns',
    });
    assert.equal(exact.exactRange, true);
    assert.equal(exact.totals.find(row => row.dataset === 'dns')?.events, '1');
    assert.equal(exact.totals.find(row => row.dataset === 'sessions')?.uploadBytes, '9007199254740993');
    assert.equal(exact.ranking.entries[0].dimensionKey, 'example.com');
    const blocked = await queryExactBackgroundAnalytics(prisma, account, {
      startAt: new Date(Number(at - 3_600_000n)).toISOString(),
      endAt: new Date(Number(at + 1n)).toISOString(),
      kind: 'policy', dataset: 'dns', action: 'Block', deviceId: 'device-1',
    });
    assert.equal(blocked.totals.find(row => row.dataset === 'dns')?.blocked, '1');
    await assert.rejects(queryExactBackgroundAnalytics(prisma, account, {
      startAt: new Date(Number(at - 366n * 86_400_000n)).toISOString(),
      endAt: new Date(Number(at + 1n)).toISOString(),
    }), /at most 365 days/);
    const following = await queryExactBackgroundAnalytics(prisma, account, {
      startAt: new Date(Number(at + 1n)).toISOString(), endAt: new Date(Number(at + 2n)).toISOString(),
      kind: 'domain', dataset: 'dns',
    });
    assert.equal(following.totals.length, 0);
    await prisma.analyticsPartition.update({ where: { accountId_reportDate: { accountId: account, reportDate: date } },
      data: { sourceRevision: { increment: 1 }, status: 'dirty' } });
    (service as unknown as { build: () => Promise<never> }).build = async () => {
      await prisma!.analyticsState.update({ where: { accountId: account }, data: { leaseToken: 'replacement-worker' } });
      throw new Error('Injected worker failure after lease loss.');
    };
    await (service as unknown as { process(): Promise<boolean> }).process();
    const afterLeaseLoss = await prisma.analyticsPartition.findUniqueOrThrow({
      where: { accountId_reportDate: { accountId: account, reportDate: date } },
    });
    assert.equal(afterLeaseLoss.status, 'dirty');
    assert.equal(afterLeaseLoss.attempts, 0);
    assert.equal((await prisma.analyticsRun.findFirstOrThrow({ orderBy: { startedAt: 'desc' } })).status, 'interrupted');
    await service.onModuleDestroy();
  } finally {
    await prisma?.$disconnect();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    rmSync(directory, { recursive: true, force: true });
  }
});

test('observations require complete comparable weeks and withdraw when corrected', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cloudgate-analytics-observations-'));
  const file = join(directory, 'analytics.db');
  const previousUrl = process.env.DATABASE_URL;
  const account = 'b'.repeat(32);
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const first = new Date(Date.parse(today + 'T00:00:00Z') - 14 * 86_400_000);
  const dates = Array.from({ length: 14 }, (_, index) =>
    new Date(first.getTime() + index * 86_400_000).toISOString().slice(0, 10));
  let prisma: PrismaService | undefined;
  try {
    const init = spawnSync(process.execPath, [resolve('scripts/init-sqlite.js')], {
      cwd: resolve('.'), env: { ...process.env, DATABASE_URL: 'file:' + file }, encoding: 'utf8',
    });
    assert.equal(init.status, 0, init.stderr);
    const db = new Database(file);
    try {
      const partition = db.prepare(`INSERT INTO AnalyticsPartition
        (accountId,reportDate,sourceRevision,publishedRevision,status) VALUES (?,?,1,1,'published')`);
      const core = db.prepare(`INSERT INTO AnalyticsDailyCore
        (accountId,reportDate,dataset,userKey,deviceKey,emailKey,action,eventCount,blockedCount,
          uploadBytes,downloadBytes,uploadKnown,downloadKnown)
        VALUES (?,?,?,'unknown:user','unknown:device','unknown:email',?,?,?,?,?,?,?)`);
      for (const [index, date] of dates.entries()) {
        partition.run(account, date);
        core.run(account, date, 'sessions', 'Completed', 1, 0, index < 7 ? 100 : 140, 0, 1, 1);
        core.run(account, date, 'dns', 'Block', index < 7 ? 1 : 4, index < 7 ? 1 : 4, 0, 0, 0, 0);
        if (index >= 7) db.prepare(`INSERT INTO AnalyticsDailyDimension
          (accountId,reportDate,dataset,kind,dimensionKey,userKey,deviceKey,emailKey,action,
            eventCount,uploadBytes,downloadBytes,uploadKnown,downloadKnown)
          VALUES (?,?,'sessions','service','app:service-1','unknown:user','unknown:device',
            'unknown:email','Completed',1,140,0,1,1)`).run(account, date);
      }
      const start = reportBounds(dates[0]).start;
      const end = reportBounds(dates[13]).end;
      const window = db.prepare(`INSERT INTO GatewayLogExplorerWindow
        (accountId,category,kind,endMs,startMs,availableFromMs,cursorAt,status,runId,startedAt)
        VALUES (?,?,?,?,?,?,?,'SUCCESS',?,?)`);
      for (const category of ['dns', 'network', 'http', 'sessions']) {
        window.run(account, category, 'scheduled', end, start, start, new Date(Number(end)).toISOString(),
          'test-run-' + category, new Date().toISOString());
      }
    } finally { db.close(); }
    process.env.DATABASE_URL = 'file:' + file;
    prisma = new PrismaService();
    await prisma.$connect();
    await refreshAnalyticsObservations(prisma, account);
    assert.deepEqual((await prisma.analyticsObservation.findMany({ where: { accountId: account }, orderBy: { ruleId: 'asc' } }))
      .map(row => row.ruleId), ['consumption-change-v1', 'highest-service-v1', 'repeated-blocks-v1']);
    await prisma.analyticsDailyCore.updateMany({ where: { accountId: account, reportDate: { gte: dates[7] }, dataset: 'sessions' },
      data: { uploadBytes: 100 } });
    await prisma.analyticsDailyCore.updateMany({ where: { accountId: account, reportDate: { gte: dates[7] }, dataset: 'dns' },
      data: { blockedCount: 1 } });
    await refreshAnalyticsObservations(prisma, account);
    assert.deepEqual((await prisma.analyticsObservation.findMany({ where: { accountId: account } })).map(row => row.ruleId),
      ['highest-service-v1']);
    await prisma.analyticsDailyDimension.deleteMany({ where: { accountId: account } });
    await refreshAnalyticsObservations(prisma, account);
    assert.equal(await prisma.analyticsObservation.count({ where: { accountId: account } }), 0);
  } finally {
    await prisma?.$disconnect();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    rmSync(directory, { recursive: true, force: true });
  }
});
