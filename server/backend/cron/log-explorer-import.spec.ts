import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { test, type TestContext } from 'node:test';
import { GatewayExplorerImport } from './log-explorer-import';
import { latestLogImportAt } from './log-import-schedule';
import { ExplorerError, explorerDatasets, explorerIso, explorerTimestamp, nanosecondsPerMs, parseExplorerJson,
  verifiedExplorerSlices, type ExplorerDataset, type ExplorerInterval, type ExplorerRow, type LogExplorerClient } from '../cloudflare/log-explorer';
import { mapExplorerRecords } from '../cloudflare/log-explorer-records';
import { PrismaService } from '../prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import { readSessionAnalytics, readSessionUsage } from '../logs/log-explorer-sessions';
import { gatewayLogRange } from '../logs/gateway-log-range';
import { gatewayImportCategories, type GatewayImportCategory } from '../shared/types';
import { readGatewayTotals } from '../logs/gateway-log-analytics';
import { readGatewayEventMetrics } from '../logs/log-explorer-event-metrics';
import { parseLogExplorerDateRange } from './log-explorer-range';
import { cronJobDefinitions } from './cron.jobs';
import { readGatewayHistory } from '../logs/gateway-log-history';
import { queryBackgroundAnalytics } from '../analytics/analytics-query';

test('Logs history and background analytics read committed data while a writer is active', async t => {
  const prisma = await fixture(t);
  const writer = new Database(prisma.databasePath);
  try {
    assert.equal(writer.pragma('journal_mode', { simple: true }), 'wal');
    writer.exec('BEGIN EXCLUSIVE');
    const [history, analytics] = await Promise.all([
      readGatewayHistory(prisma, accountId),
      queryBackgroundAnalytics(prisma, accountId, { start: '2026-12-10', end: '2026-12-10' }),
    ]);
    assert.deepEqual(history.runs, []);
    assert.equal(analytics.status, 'unavailable');
  } finally {
    if (writer.inTransaction) writer.exec('ROLLBACK');
    writer.close();
  }
});

test('a selected IST date range imports four datasets without advancing scheduled windows and can refresh stored days', async t => {
  const prisma = await fixture(t);
  const range = parseLogExplorerDateRange({ from: '2026-12-10', through: '2026-12-11' }, new Date(restart));
  const dnsRows: ExplorerRow[] = [
    { datetime: timestamp(Date.parse('2026-12-10T00:00:00Z')), queryid: 'day-one', queryname: 'one.example.test' },
    { datetime: timestamp(Date.parse('2026-12-10T19:00:00Z')), queryid: 'day-two', queryname: 'two.example.test' },
  ];
  const eventTimes = dnsRows.map(row => row.datetime as string);
  const { client, queried } = fakeClient({
    dns: dnsRows,
    network: eventTimes.map((datetime, index) => ({ datetime, sessionid: `network-${index}`, action: 'allow' })),
    http: eventTimes.map((datetime, index) => ({ datetime, requestid: `http-${index}`, action: 'allow' })),
    sessions: eventTimes.map((sessionendtime, index) => ({ sessionendtime, sessionstarttime: sessionendtime,
      sessionid: `session-${index}`, bytessent: 1, bytesreceived: 2 })),
  });
  const job = importer(prisma, client);
  assert.equal((await job.run(new Date(restart), schedule, 'manual', 'range-one', undefined, range)).status, 'success');
  assert.equal(await prisma.cloudflareDNSLog.count(), 2);
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { kind: 'scheduled' } }), 0);
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { kind: 'manual' } }), 8);
  assert.deepEqual([...new Set(queried.map(item => item.category))].sort(), [...gatewayImportCategories].sort());
  assert.ok(queried.every(item => item.interval.from >= range.startMs * nanosecondsPerMs && item.interval.to <= range.endMs * nanosecondsPerMs));
  // Source totals for every dataset and day are fetched before the first hourly import.
  assert.deepEqual(queried.slice(0, 8).map(item => item.category),
    gatewayImportCategories.flatMap(category => [category, category]));
  const secondDay = (range.startMs + BigInt(day)) * nanosecondsPerMs;
  const hourlyOrder = [...new Set(queried.filter(item => item.interval.to - item.interval.from === ns(3_600_000))
    .map(item => `${item.interval.from < secondDay ? 1 : 2}:${item.category}`))];
  assert.deepEqual(hourlyOrder, [1, 2].flatMap(dayNumber =>
    gatewayImportCategories.map(category => `${dayNumber}:${category}`)));
  queried.length = 0;
  dnsRows.push({ datetime: timestamp(Date.parse('2026-12-10T20:00:00Z')), queryid: 'late', queryname: 'late.example.test' });
  assert.equal((await job.run(new Date(restart), schedule, 'manual', 'range-two', undefined, range)).status, 'success');
  assert.equal(await prisma.cloudflareDNSLog.count(), 3);
  assert.ok(queried.length > 0, 'a successful manual range can be fetched again for late records');
  const dayTwo = await prisma.gatewayLogImportAttempt.findFirst({ where: { runId: 'range-two', category: 'dns',
    windowStart: new Date(Date.parse('2026-12-10T18:30:00Z')) } });
  assert.deepEqual({ fetched: dayTwo?.fetched, inserted: dayTwo?.inserted, duplicates: dayTwo?.duplicates,
    sourceCountStart: dayTwo?.sourceCountStart, storedCount: dayTwo?.storedCount },
  { fetched: 2, inserted: 1, duplicates: 1, sourceCountStart: 2n, storedCount: 2n });
});

test('Import history shows all source counts and the active dataset day before its first fetch finishes', async t => {
  const prisma = await fixture(t);
  const range = parseLogExplorerDateRange({ from: '2026-12-10', through: '2026-12-10' }, new Date(restart));
  const { client } = fakeClient({ dns: [{ datetime: explorerIso(range.startMs * nanosecondsPerMs + 1n),
    queryid: 'live', queryname: 'live.example.test' }] });
  const originalRead = client.read.bind(client);
  let release!: () => void;
  const waitForRelease = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const enteredRead = new Promise<void>(resolve => { entered = resolve; });
  t.mock.method(client, 'read', async (definition: ExplorerDataset, interval: ExplorerInterval, limit: number) => {
    entered();
    await waitForRelease;
    return originalRead(definition, interval, limit);
  });
  const pending = importer(prisma, client).run(new Date(restart), schedule, 'manual', 'live-progress', undefined, range);
  try {
    await enteredRead;
    const history = await readGatewayHistory(prisma, accountId, undefined, 'live-progress');
    const live = history.runs[0];
    assert.equal(live.status, 'running');
    assert.equal(live.windows.length, 4);
    assert.ok(live.windows.every(window => window.sourceCountStart === '0' || window.sourceCountStart === '1'));
    const dns = live.windows.find(window => window.category === 'dns');
    assert.equal(dns?.phase, 'FETCHING');
    assert.equal(dns?.sourceCountStart, '1');
    assert.equal(dns?.fetched, 0);
  } finally { release(); }
  assert.equal((await pending).status, 'success');
  const completed = await readGatewayHistory(prisma, accountId);
  const dns = completed.runs[0].windows.find(window => window.category === 'dns');
  assert.equal(dns?.fetched, 1);
  assert.equal(dns?.inserted, 1);
  assert.equal(dns?.storedCount, '1');
});

test('startup recovery resumes a failed selected range before the legacy cutover', async t => {
  const prisma = await fixture(t);
  const range = parseLogExplorerDateRange({ from: '2026-12-10', through: '2026-12-10' }, new Date(restart));
  let fail = true;
  let dnsCounts = 0;
  const { client } = fakeClient({ dns: [
    { datetime: timestamp(Date.parse('2026-12-09T19:00:00Z')), queryid: 'historical', queryname: 'historical.example.test' },
  ] }, category => {
    if (category === 'dns' && fail && ++dnsCounts === 2) { fail = false; throw new ExplorerError('temporary outage', 'transient'); }
  });
  const job = importer(prisma, client);
  assert.equal((await job.run(new Date(restart), schedule, 'manual', 'failed-range', undefined, range)).status, 'partial');
  assert.equal(await prisma.cloudflareDNSLog.count(), 0);
  assert.equal((await job.run(new Date(slot), schedule, 'scheduled', 'recovery')).status, 'success');
  assert.equal(await prisma.cloudflareDNSLog.count(), 1);
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { kind: 'manual', category: 'dns', status: 'PENDING_RETRY' } }), 0);
});

test('cancelling an active range keeps completed records and prevents automatic range recovery', async t => {
  const prisma = await fixture(t);
  const range = parseLogExplorerDateRange({ from: '2026-12-10', through: '2026-12-11' }, new Date(restart));
  const { client } = fakeClient({ dns: [
    { datetime: timestamp(Date.parse('2026-12-10T00:00:00Z')), queryid: 'kept', queryname: 'kept.example.test' },
  ] });
  const originalCount = client.count.bind(client);
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const blocked = new Promise<void>(resolve => { entered = resolve; });
  let held = false;
  client.count = async (definition, interval) => {
    if (!held && definition.category === 'dns' && interval.from >= (range.startMs + BigInt(day)) * nanosecondsPerMs &&
      await prisma.gatewayLogExplorerWindow.count({ where: { category: 'dns', kind: 'manual', status: 'SUCCESS' } })) {
      held = true;
      entered();
      await waiting;
    }
    return originalCount(definition, interval);
  };
  const job = importer(prisma, client);
  const running = job.run(new Date(restart), schedule, 'manual', 'cancel-range', undefined, range);
  t.after(() => release());
  await blocked;
  const cancellation = await job.requestCancel('cancel-range');
  assert.equal(cancellation.status, 'cancelling');
  assert.equal((await job.activeRun())?.status, 'cancelling');
  release();
  assert.equal((await running).status, 'cancelled');
  assert.equal((await job.latestRun())?.status, 'cancelled');
  assert.equal(await prisma.cloudflareDNSLog.count(), 1);
  assert.ok(await prisma.gatewayLogExplorerWindow.count({ where: { runId: 'cancel-range', status: 'SUCCESS' } }) > 0);
  const windows = await prisma.gatewayLogExplorerWindow.findMany({ where: { runId: 'cancel-range' },
    select: { category: true, status: true } });
  assert.ok(windows.some(window => window.status === 'CANCELLED'), JSON.stringify(windows));
  assert.equal((await job.recoveryDue(schedule))?.range, undefined);
  await assert.rejects(job.requestCancel('cancel-range'), /no longer running/);
});

test('a cancelled scheduled import can be retried on a later scheduled run', async t => {
  const prisma = await fixture(t);
  const { client } = fakeClient({ dns: [
    { datetime: timestamp(slot - 60_000), queryid: 'scheduled', queryname: 'scheduled.example.test' },
  ] });
  const originalCount = client.count.bind(client);
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const blocked = new Promise<void>(resolve => { entered = resolve; });
  let held = false;
  client.count = async (definition, interval) => {
    if (!held && definition.category === 'dns') { held = true; entered(); await waiting; }
    return originalCount(definition, interval);
  };
  const job = importer(prisma, client);
  const running = job.run(new Date(slot), schedule, 'scheduled', 'cancel-scheduled');
  t.after(() => release());
  await blocked;
  assert.equal((await job.requestCancel('cancel-scheduled')).status, 'cancelling');
  release();
  assert.equal((await running).status, 'cancelled');
  assert.equal(await prisma.gatewayLogCheckpoint.count(), 0);
  assert.equal(await job.recoveryDue(schedule), null);
  assert.equal((await job.run(new Date(slot), schedule, 'scheduled', 'later-scheduled')).status, 'success');
  assert.equal(await prisma.gatewayLogCheckpoint.count(), 4);
  assert.equal(await prisma.cloudflareDNSLog.count(), 1);
});

test('startup finalizes an expired cancellation without replaying its selected range', async t => {
  const prisma = await fixture(t);
  const runId = 'expired-cancellation';
  const startMs = BigInt(slot - day);
  const endMs = BigInt(slot);
  await prisma.gatewayLogExplorerState.create({ data: { accountId, cutoverMs: startMs, firstSlotMs: endMs,
    leaseToken: runId, leaseUntilMs: BigInt(restart - 1) } });
  await prisma.logImportHistory.create({ data: { id: runId, accountId, trigger: 'manual',
    job_name: cronJobDefinitions.cloudflare24HrLogs.name, started_at: new Date(slot), status: 'CANCELLING',
    rangeStartMs: startMs, rangeEndMs: endMs, leaseUntil: new Date(restart - 1) } });
  await prisma.gatewayLogExplorerWindow.create({ data: { accountId, category: 'dns', kind: 'manual',
    startMs, endMs, availableFromMs: startMs, cursorAt: timestamp(slot - day), status: 'RUNNING',
    runId, startedAt: new Date(slot) } });
  const job = importer(prisma, fakeClient({}).client);
  assert.equal((await job.recoveryDue(schedule))?.range, undefined);
  assert.equal((await prisma.logImportHistory.findUniqueOrThrow({ where: { id: runId } })).status, 'CANCELLED');
  assert.equal((await prisma.gatewayLogExplorerWindow.findFirstOrThrow({ where: { runId } })).status, 'CANCELLED');
});

test('repeating an interrupted selected range imports late rows before its saved cursor', async t => {
  const prisma = await fixture(t);
  const range = parseLogExplorerDateRange({ from: '2026-12-10', through: '2026-12-10' }, new Date(restart));
  const firstHour = range.startMs * nanosecondsPerMs;
  const secondHour = firstHour + 3_600_000n * nanosecondsPerMs;
  const dnsRows: ExplorerRow[] = [
    { datetime: explorerIso(firstHour + 30n * 60n * nanosecondsPerMs), queryid: 'initial', queryname: 'initial.example.test' },
  ];
  let interrupt = true;
  const { client, queried } = fakeClient({ dns: dnsRows }, (category, interval) => {
    if (category === 'dns' && interval.from >= secondHour && interrupt) {
      interrupt = false;
      throw new ExplorerError('temporary outage', 'transient');
    }
  });
  const job = importer(prisma, client);
  assert.equal((await job.run(new Date(restart), schedule, 'manual', 'interrupted-range', undefined, range)).status, 'partial');
  assert.equal(await prisma.cloudflareDNSLog.count(), 1);
  const pending = await prisma.gatewayLogExplorerWindow.findFirst({ where: { category: 'dns', kind: 'manual' } });
  assert.equal(pending?.status, 'PENDING_RETRY');
  assert.equal(explorerTimestamp(pending?.cursorAt), secondHour);

  dnsRows.push({ datetime: explorerIso(firstHour + 15n * 60n * nanosecondsPerMs), queryid: 'late', queryname: 'late.example.test' });
  queried.length = 0;
  assert.equal((await job.run(new Date(restart), schedule, 'manual', 'repeated-range', undefined, range)).status, 'success');
  assert.equal(await prisma.cloudflareDNSLog.count(), 2);
  assert.ok(queried.some(item => item.category === 'dns' && item.interval.from === firstHour));
});

test('a 31-day selection verifies all four datasets and retains every day as durable work', async t => {
  const prisma = await fixture(t);
  const priorLookback = process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS;
  process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS = '365';
  t.after(() => {
    if (priorLookback === undefined) delete process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS;
    else process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS = priorLookback;
  });
  const range = { startMs: BigInt(Date.parse('2026-11-09T18:30:00Z')),
    endMs: BigInt(Date.parse('2026-12-10T18:30:00Z')) };
  const at = explorerIso(range.startMs * nanosecondsPerMs + 30n * 60n * nanosecondsPerMs);
  const { client } = fakeClient({
    dns: [{ datetime: at, queryid: 'month-dns', queryname: 'month.example.test' }],
    network: [{ datetime: at, sessionid: 'month-network', action: 'allow' }],
    http: [{ datetime: at, requestid: 'month-http', action: 'allow' }],
    sessions: [{ sessionendtime: at, sessionstarttime: at, sessionid: 'month-session', bytessent: 1, bytesreceived: 2 }],
  });
  t.mock.method(client, 'dataset', async (category: GatewayImportCategory) =>
    ({ ...dataset(category), createdAtMs: Number(range.startMs) - day }));
  const job = importer(prisma, client);
  const monthOutcome = await job.run(new Date(restart), schedule, 'manual', 'month-range', undefined, range);
  assert.equal(monthOutcome.status, 'success', monthOutcome.message);
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { runId: 'month-range', status: 'SUCCESS' } }), 124);
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { runId: 'month-range', sourceCountEnd: 1n, storedCount: 1n } }), 4);
  assert.deepEqual((await job.latestRun())?.progress, { total: 124, completed: 124, pending: 0, failed: 0, gaps: 0,
    sourceRecords: '4', storedRecords: '4' });
});

test('a selected range records a failed run and recovers when queuing stops after an earlier day', async t => {
  const prisma = await fixture(t);
  const range = { startMs: BigInt(Date.parse('2026-12-07T18:30:00Z')),
    endMs: BigInt(Date.parse('2026-12-10T18:30:00Z')) };
  const { client } = fakeClient({});
  t.mock.method(client, 'dataset', async (category: GatewayImportCategory) =>
    ({ ...dataset(category), createdAtMs: Number(range.startMs) - day }));
  const originalTransaction = prisma.$transaction.bind(prisma);
  let queueDays = 0;
  Object.defineProperty(prisma, '$transaction', { configurable: true, value: ((operation: unknown, options?: unknown) => {
    if (typeof operation === 'function' && (options as { timeout?: number } | undefined)?.timeout === 15_000 &&
      ++queueDays === 2) throw new Error('temporary SQLite contention');
    return originalTransaction(operation as never, options as never);
  }) as typeof prisma.$transaction });
  const first = await importer(prisma, client).run(new Date(restart), schedule, 'manual', 'queue-interrupted', undefined, range);
  assert.equal(first.status, 'failed');
  assert.equal(await prisma.gatewayLogImportAttempt.count({ where: { runId: 'queue-interrupted' } }), 4);
  assert.equal((await prisma.logImportHistory.findUniqueOrThrow({ where: { id: 'queue-interrupted' } })).status, 'FAILED');
  assert.equal((await importer(prisma, client).latestRun())?.status, 'failed');
  delete (prisma as unknown as Record<string, unknown>).$transaction;

  const resumed = await importer(prisma, client).run(new Date(restart), schedule, 'manual', 'queue-recovered', undefined,
    { ...range, recover: true });
  assert.equal(resumed.status, 'success', resumed.message);
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { kind: 'manual', status: 'SUCCESS' } }), 12);
});

test('a failed selected day leaves later days queued and the full range recovers', async t => {
  const prisma = await fixture(t);
  const range = { startMs: BigInt(Date.parse('2026-12-07T18:30:00Z')),
    endMs: BigInt(Date.parse('2026-12-10T18:30:00Z')) };
  let fail = true;
  let failedDayCounts = 0;
  const { client } = fakeClient({}, (category, interval) => {
    if (category === 'dns' && interval.from === (range.startMs + BigInt(day)) * nanosecondsPerMs &&
        fail && ++failedDayCounts === 2) {
      fail = false;
      throw new ExplorerError('temporary outage', 'transient');
    }
  });
  t.mock.method(client, 'dataset', async (category: GatewayImportCategory) =>
    ({ ...dataset(category), createdAtMs: Number(range.startMs) - day }));
  const job = importer(prisma, client);
  assert.equal((await job.run(new Date(restart), schedule, 'manual', 'range-partial', undefined, range)).status, 'partial');
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { runId: 'range-partial' } }), 12);
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { runId: 'range-partial', status: 'PENDING_RETRY' } }), 1);
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { runId: 'range-partial', status: 'SUCCESS' } }), 11);
  const recovery = await job.recoveryDue(schedule);
  assert.deepEqual(recovery?.range, { ...range, recover: true });
  const recoveryOutcome = await job.run(new Date(restart), schedule, 'manual', 'range-recovery', undefined, recovery?.range);
  assert.equal(recoveryOutcome.status, 'success', recoveryOutcome.message);
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { runId: 'range-recovery', status: 'SUCCESS' } }), 12);
  assert.equal(await prisma.gatewayLogImportAttempt.count({ where: { runId: 'range-recovery', status: 'QUEUED' } }), 0);
  assert.equal((await job.latestRun())?.progress?.pending, 0);
});

test('a 30-day restart resumes DNS at day 26 without recounting its first 25 verified days', async t => {
  const prisma = await fixture(t);
  const previousLookback = process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS;
  process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS = '365';
  t.after(() => {
    if (previousLookback === undefined) delete process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS;
    else process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS = previousLookback;
  });
  const range = { startMs: BigInt(Date.parse('2026-11-10T18:30:00Z')),
    endMs: BigInt(Date.parse('2026-12-10T18:30:00Z')) };
  const firstUnfinished = range.startMs + 25n * BigInt(day);
  await prisma.gatewayLogExplorerState.create({ data: { accountId, cutoverMs: range.startMs,
    firstSlotMs: BigInt(slot), leaseToken: 'crashed-range', leaseUntilMs: BigInt(restart - 1) } });
  await prisma.logImportHistory.create({ data: { id: 'crashed-range', accountId, trigger: 'manual',
    job_name: cronJobDefinitions.cloudflare24HrLogs.name, started_at: new Date(restart - 60_000),
    status: 'STARTED', leaseUntil: new Date(restart - 1), rangeStartMs: range.startMs, rangeEndMs: range.endMs } });
  await prisma.gatewayLogExplorerWindow.createMany({ data: Array.from({ length: 25 }, (_, index) => {
    const startMs = range.startMs + BigInt(index * day);
    const endMs = startMs + BigInt(day);
    return { accountId, category: 'dns', kind: 'manual', startMs, endMs, availableFromMs: startMs,
      cursorAt: timestamp(Number(endMs)), status: 'SUCCESS', runId: 'crashed-range',
      startedAt: new Date(restart - 60_000), finishedAt: new Date(restart - 30_000),
      sourceCountEnd: 0n, storedCount: 0n };
  }) });
  const { client, queried } = fakeClient({});
  t.mock.method(client, 'dataset', async (category: GatewayImportCategory) =>
    ({ ...dataset(category), createdAtMs: Number(range.startMs) - day }));
  const job = importer(prisma, client);
  assert.deepEqual((await job.recoveryDue(schedule))?.range, { ...range, recover: true });
  const outcome = await job.run(new Date(restart), schedule, 'manual', 'resumed-range', undefined,
    { ...range, recover: true });
  assert.equal(outcome.status, 'success', outcome.message);
  const dnsQueries = queried.filter(item => item.category === 'dns');
  assert.ok(dnsQueries.length > 0);
  assert.ok(dnsQueries.every(item => item.interval.from >= firstUnfinished * nanosecondsPerMs));
  assert.ok(queried.some(item => item.category === 'network' && item.interval.from === range.startMs * nanosecondsPerMs));
  assert.equal(await prisma.gatewayLogExplorerWindow.count({ where: { runId: 'resumed-range', category: 'dns', status: 'SUCCESS' } }), 30);
  assert.equal(await prisma.gatewayLogImportAttempt.count({ where: { runId: 'resumed-range', category: 'dns', status: 'SUCCESS' } }), 30);
});

test('a source count change resets the daily cursor and is reconciled on recovery', async t => {
  const prisma = await fixture(t);
  const range = parseLogExplorerDateRange({ from: '2026-12-10', through: '2026-12-10' }, new Date(restart));
  const at = range.startMs * nanosecondsPerMs;
  const rows: ExplorerRow[] = [{ datetime: explorerIso(at + 15n * 60n * nanosecondsPerMs), queryid: 'first' }];
  let dayCounts = 0;
  const { client } = fakeClient({ dns: rows }, (category, interval) => {
    if (category === 'dns' && interval.from === at && interval.to === range.endMs * nanosecondsPerMs && ++dayCounts === 3) {
      rows.push({ datetime: explorerIso(at + 30n * 60n * nanosecondsPerMs), queryid: 'late' });
    }
  });
  const job = importer(prisma, client);
  assert.equal((await job.run(new Date(restart), schedule, 'manual', 'count-shift', undefined, range)).status, 'partial');
  const pending = await prisma.gatewayLogExplorerWindow.findFirst({ where: { category: 'dns', kind: 'manual' } });
  assert.equal(pending?.sourceCountStart, 1n);
  assert.equal(pending?.sourceCountEnd, 2n);
  assert.equal(pending?.storedCount, 1n);
  assert.equal(explorerTimestamp(pending?.cursorAt), at);
  const countRecovery = await job.run(new Date(restart), schedule, 'manual', 'count-recovery', undefined,
    { ...range, recover: true });
  assert.equal(countRecovery.status, 'success', countRecovery.message);
  assert.equal(await prisma.cloudflareDNSLog.count(), 2);
});

const accountId = 'a'.repeat(32);
const schedule = '0 5 * * *';
const slot = Date.parse('2026-12-10T23:30:00Z');
const restart = slot + 3 * 3_600_000;
const day = 86_400_000;
const ns = (ms: number) => BigInt(ms) * nanosecondsPerMs;
const timestamp = (ms: number) => explorerIso(ns(ms));

async function fixture(t: TestContext) {
  const folder = mkdtempSync(path.join(tmpdir(), 'cloudgate-explorer-'));
  const databaseUrl = 'file:' + path.join(folder, 'test.db');
  const root = path.resolve(__dirname, '../../..');
  const env = { ...process.env, DATABASE_URL: databaseUrl };
  delete env.NODE_OPTIONS;
  const initial = spawnSync(process.execPath, ['scripts/init-sqlite.js'], { cwd: root, env, encoding: 'utf8', timeout: 15000 });
  assert.ifError(initial.error);
  assert.equal(initial.status, 0, initial.stderr);
  const before = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  const prisma = new PrismaService();
  if (before === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = before;
  await prisma.$connect();
  t.after(async () => {
    await prisma.$disconnect();
    rmSync(folder, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ['Date'], now: restart });
  return prisma;
}

function dataset(category: GatewayImportCategory): ExplorerDataset {
  return { category, name: explorerDatasets[category].name, timestamp: category === 'sessions' ? 'sessionendtime' : 'datetime',
    fields: explorerDatasets[category].fields.toLowerCase().split(' '), unavailable: [], createdAtMs: slot - 2 * day };
}

function fakeClient(logs: Partial<Record<GatewayImportCategory, ExplorerRow[]>>, before?: (category: GatewayImportCategory, interval: ExplorerInterval) => void) {
  const queried: { category: GatewayImportCategory; interval: ExplorerInterval }[] = [];
  const matching = (definition: ExplorerDataset, interval: ExplorerInterval) => (logs[definition.category] ?? []).filter(row => {
    const time = explorerTimestamp(row[definition.timestamp])!;
    return time >= interval.from && time < interval.to;
  });
  const client = {
    accountId, dataset: async (category: GatewayImportCategory) => dataset(category),
    async count(definition: ExplorerDataset, interval: ExplorerInterval) {
      queried.push({ category: definition.category, interval });
      before?.(definition.category, interval);
      return matching(definition, interval).length;
    },
    async read(definition: ExplorerDataset, interval: ExplorerInterval, limit: number) {
      return matching(definition, interval).slice(0, limit);
    },
  } as LogExplorerClient;
  return { client, queried };
}

function importer(prisma: PrismaService, client: LogExplorerClient) {
  const cloudflare = { getConfiguredAccountId: async () => accountId, createLogExplorerClient: async () => client };
  return new GatewayExplorerImport(prisma, cloudflare as unknown as CloudflareService, new NotificationsService(prisma));
}

test('a startup at 8 AM catches up the original 5 AM window for all four datasets', async t => {
  const prisma = await fixture(t);
  const starts = timestamp(slot - day);
  const ends = timestamp(slot);
  const { client, queried } = fakeClient({
    dns: [
      { datetime: starts, queryid: 'exact-start', queryname: 'example.test', resolverdecision: 'blockedRule', policyid: 'abc',
        policyname: 'Original policy', isresponsecached: false, rcode: 0, querytype: 28,
        querycategoryids: [], queryapplicationids: [1], resolvedips: ['2001:db8::1'] },
      { datetime: ends, queryid: 'exact-end', queryname: 'outside.example.test', resolverdecision: 'allowedRule' },
    ],
    network: [
      { datetime: starts, sessionid: 'same-session', action: 'allow', applicationids: [1] },
      { datetime: starts, sessionid: 'same-session', action: 'block', applicationids: [1] },
    ],
    http: [
      { datetime: starts, requestid: 'http-1', sessionid: 'same-session', action: 'allow', applicationids: [1],
        httpstatuscode: 0, httpmethod: 'GET', url: 'https://user:password@example.test/path?token=secret#private' },
      { datetime: starts, requestid: 'http-2', sessionid: 'same-session', action: 'allow', applicationids: [1] },
    ],
    sessions: [{
      sessionstarttime: '2026-12-09T22:00:00.123456789Z', sessionendtime: '2026-12-10T01:00:00.123456789Z',
      sessionid: 'same-session', protocol: 'TCP', bytesreceived: 9_007_199_254_740_993n, bytessent: 0,
      offramp: 'CFD_TUNNEL', destinationtunnelid: 'test-tunnel', originip: '192.0.2.10', originport: 443,
    }],
  });
  await prisma.application.create({ data: { name: 'Private service', exposureType: 'WARP', destinationType: 'IP',
    destinationUrl: 'https://192.0.2.10:443', tunnelId: 'test-tunnel' } });
  const job = importer(prisma, client);
  assert.equal(latestLogImportAt(schedule, new Date(restart))?.getTime(), slot);
  assert.deepEqual(await job.recoveryDue(schedule), { slot: new Date(slot), waitMs: 0 });
  const result = await job.run(new Date(slot), schedule, 'scheduled', 'run-1');
  assert.equal(result.status, 'success', result.message);
  for (const category of gatewayImportCategories) {
    const requests = queried.filter(query => query.category === category);
    assert.equal(requests[0].interval.from, ns(slot - day));
    assert.equal(requests.at(-1)?.interval.to, ns(slot));
  }
  assert.equal(await job.recoveryDue(schedule), null);
  assert.equal(await prisma.cloudflareDNSLog.count(), 1);
  const dns = await prisma.cloudflareDNSLog.findFirstOrThrow();
  assert.equal(dns.is_response_cached, false);
  assert.equal(dns.rcode, 0);
  assert.equal(dns.loggedPolicyName, 'Original policy');
  assert.equal(await prisma.cloudflareNetworkLog.count({ where: { session_id: 'same-session' } }), 2);
  const http = await prisma.cloudflareHTTPLog.findFirstOrThrow({ where: { request_id: 'http-1' } });
  assert.equal(http.url, 'https://example.test/path');
  assert.equal(http.http_status_code, 0);
  const session = await prisma.cloudflareNetworkSession.findFirstOrThrow();
  assert.equal(session.bytesReceived, 9_007_199_254_740_993n);
  assert.equal(session.sessionEnd, '2026-12-10T01:00:00.123456789Z');
  assert.equal(session.sessionStart, '2026-12-09T22:00:00.123456789Z');
  const range = gatewayLogRange('1', String(slot));
  const usage = await readSessionAnalytics(prisma, accountId, range);
  assert.equal(usage.coverage, 'complete');
  assert.equal(usage.completedSessions, 1);
  assert.equal(usage.uploadBytes, '0');
  assert.equal(usage.downloadBytes, '9007199254740993');
  assert.equal(usage.rankings.find(rank => rank.dimension === 'application')?.entries[0]?.downloadBytes, '9007199254740993');
  assert.equal(usage.rankings.find(rank => rank.dimension === 'privateService')?.entries[0]?.value, 'Private service');
  assert.equal(usage.series[0]?.downloadBytes, '9007199254740993');
  const counts = await readGatewayTotals(prisma, accountId, range, { email: '', actions: [] });
  assert.equal(counts.categories.find(category => category.category === 'dns')?.blocked, 1);
  const metrics = await readGatewayEventMetrics(prisma, accountId, 'dns', range, { email: '', actions: [] });
  assert.equal(metrics.dnsHealth?.measuredCache, 1);
  assert.equal(metrics.dnsHealth?.cacheHitRate, 0);
  assert.deepEqual(metrics.dimensions.find(group => group.kind === 'application')?.entries, [{ value: '1', count: 1 }]);
  const rerun = await job.run(new Date(slot), schedule, 'scheduled', 'run-again');
  assert.equal(rerun.status, 'success');
  assert.equal(await prisma.cloudflareHTTPLog.count(), 2);
});

test('a failed dataset resumes from its durable cursor while the other three stay complete', async t => {
  const prisma = await fixture(t);
  const from = slot - day;
  const first = timestamp(from + 5000);
  const input = { dns: [{ datetime: first, queryid: 'one', queryname: '.', resolverdecision: 'allowedRule' }] };
  const { client } = fakeClient(input, (category, interval) => {
    if (category === 'dns' && interval.from >= ns(from + 3_600_000)) throw new ExplorerError('Simulated provider outage.', 'transient');
  });
  const result = await importer(prisma, client).run(new Date(slot), schedule, 'scheduled', 'run-1');
  assert.equal(result.status, 'partial');
  assert.equal(await prisma.gatewayLogCheckpoint.count(), 3);
  const failed = await prisma.gatewayLogExplorerWindow.findFirstOrThrow({ where: { category: 'dns' } });
  assert.equal(failed.status, 'PENDING_RETRY');
  assert.equal(failed.cursorAt, timestamp(from + 3_600_000));
  const resumed = fakeClient(input);
  const recovery = importer(prisma, resumed.client);
  assert.deepEqual(await recovery.recoveryDue(schedule), { slot: new Date(slot), waitMs: 0 });
  assert.equal((await recovery.run(new Date(slot), schedule, 'scheduled', 'run-2')).status, 'success');
  assert.ok(resumed.queried.every(query => query.category === 'dns' && query.interval.from >= ns(from + 3_600_000)));
  assert.equal(await prisma.cloudflareDNSLog.count(), 1);
  assert.equal(await prisma.gatewayLogCheckpoint.count(), 4);
});

test('46,000 rows survive the response cap, a narrow-resource error and exact timestamp ties', async () => {
  const start = ns(slot - day);
  const end = ns(slot);
  const events = Array.from({ length: 46_000 }, (_, index) =>
    start + BigInt(Math.floor(index / 4)) * (end - start) / 11_500n);
  let queries = 0;
  const client = {
    count: async (_dataset: ExplorerDataset, { from, to }: ExplorerInterval) => {
      queries += 1;
      if (to - from > 4n * ns(3_600_000)) throw new ExplorerError('Too large', 'narrow', 507);
      return events.filter(time => time >= from && time < to).length;
    },
    read: async (_dataset: ExplorerDataset, { from, to }: ExplorerInterval, limit: number) =>
      events.filter(time => time >= from && time < to).slice(0, limit).map(time => ({ datetime: explorerIso(time) })),
  };
  let observed = 0;
  let cursor = start;
  for await (const slice of verifiedExplorerSlices(client, dataset('dns'), { from: start, to: end })) {
    assert.equal(slice.interval.from, cursor);
    assert.ok(slice.rows.length < 1000);
    observed += slice.rows.length;
    cursor = slice.interval.to;
  }
  assert.equal(cursor, end);
  assert.equal(observed, 46_000);
  assert.ok(queries > 46 && queries < 150);
  await assert.rejects(async () => {
    for await (const slice of verifiedExplorerSlices({ ...client, count: async () => 1000 }, dataset('dns'), { from: start, to: start + 1n })) {
      assert.fail('An incomplete interval was accepted with ' + slice.rows.length + ' rows.');
    }
  }, /Unable to split/);
});

test('exact JSON integers and projected multiplicity survive round trips into event IDs', () => {
  assert.deepEqual(parseExplorerJson('{"large":9007199254740993,"small":0,"false":false}'),
    { large: 9_007_199_254_740_993n, small: 0, false: false });
  const interval = { from: ns(slot - day), to: ns(slot) };
  const row = { datetime: timestamp(slot - day), sessionid: 'same', action: 'allow' };
  const result = mapExplorerRecords(dataset('network'), accountId, interval, [row, row]);
  assert.equal(new Set(result.map(event => event.id)).size, 2);
  assert.deepEqual(mapExplorerRecords(dataset('network'), accountId, interval, [row, row]).map(event => event.id),
    result.map(event => event.id));
  assert.notEqual(mapExplorerRecords(dataset('network'), 'b'.repeat(32), interval, [row])[0].id, result[0].id);
});

test('HTTP Explorer destination port is retained for exact origin attribution', () => {
  const interval = { from: ns(slot - day), to: ns(slot) };
  const record = mapExplorerRecords(dataset('http'), accountId, interval, [{
    datetime: timestamp(slot - day), requestid: 'origin-request', action: 'allow',
    httphost: 'vault.example.test', destinationip: '192.0.2.20', destinationport: 8443,
  }])[0];
  assert.equal((record as { destination_port?: number }).destination_port, 8443);
});

test('missing session coverage is distinct from zero usage and conflicting records are excluded', async t => {
  const prisma = await fixture(t);
  const range = gatewayLogRange('1', String(slot));
  assert.equal((await readSessionUsage(prisma, accountId, range)).totalBytes, null);
  const { client } = fakeClient({});
  assert.equal((await importer(prisma, client).run(new Date(slot), schedule, 'scheduled', 'empty')).status, 'success');
  assert.equal((await readSessionUsage(prisma, accountId, range)).totalBytes, '0');
  const sessionEnd = BigInt(slot - day + 5000);
  await prisma.cloudflareNetworkSession.createMany({ data: [1, 2].map(value => ({
    id: 'sample-' + value, sourceAccountId: accountId, sessionId: 'conflicting', sourceDatetime: timestamp(Number(sessionEnd)),
    importedAt: new Date(), eventTimeMs: sessionEnd, sessionEndMs: sessionEnd, bytesReceived: BigInt(value),
  })) });
  const conflict = await readSessionUsage(prisma, accountId, range);
  assert.equal(conflict.coverage, 'partial');
  assert.equal(conflict.ambiguousSessions, 1);
  assert.equal(conflict.downloadBytes, null);
});

test('replays late rows and declines overlapping imports while a different run owns the account', async t => {
  const prisma = await fixture(t);
  const logs: ExplorerRow[] = [];
  const { client } = fakeClient({ dns: logs });
  const firstCount = client.count.bind(client);
  let release!: () => void;
  let startQuery!: () => void;
  const inQuery = new Promise<void>(resolve => { startQuery = resolve; });
  const releaseQuery = new Promise<void>(resolve => { release = resolve; });
  const mock = t.mock.method(client, 'count', firstCount);
  mock.mock.mockImplementationOnce(async (definition, interval) => {
    startQuery();
    await releaseQuery;
    return firstCount(definition, interval);
  });
  const first = importer(prisma, client).run(new Date(slot), schedule, 'scheduled', 'worker-one');
  await inQuery;
  try {
    const concurrent = await importer(prisma, client).run(new Date(restart), schedule, 'manual', 'worker-two');
    assert.equal(concurrent.status, 'partial');
    assert.match(concurrent.message, /already running/);
  } finally {
    release();
  }
  assert.equal((await first).status, 'success');
  logs.push({ datetime: timestamp(slot - 15 * 60_000), queryid: 'late', queryname: 'late.test', resolverdecision: 'blockedRule' });
  t.mock.timers.tick(day);
  const next = await importer(prisma, client).run(new Date(slot + day), schedule, 'scheduled', 'worker-three');
  assert.equal(next.status, 'success', next.message);
  assert.equal(await prisma.cloudflareDNSLog.count({ where: { query_id: 'late' } }), 1);
  const replay = await prisma.gatewayLogExplorerWindow.findFirstOrThrow({ where: { category: 'dns', kind: 'replay' } });
  assert.equal(replay.endMs, BigInt(slot));
  assert.equal(replay.inserted, 1);
});

test('dataset activation limits coverage and is recorded as a gap rather than verified empty data', async t => {
  const prisma = await fixture(t);
  const { client } = fakeClient({});
  t.mock.method(client, 'dataset', async category => ({
    ...dataset(category), createdAtMs: category === 'sessions' ? slot - 3_600_000 : slot - day,
  }));
  const result = await importer(prisma, client).run(new Date(slot), schedule, 'scheduled', 'activation');
  assert.equal(result.status, 'partial');
  assert.equal(await prisma.gatewayLogCheckpoint.count(), 3);
  const window = await prisma.gatewayLogExplorerWindow.findFirstOrThrow({ where: { category: 'sessions' } });
  assert.equal(window.status, 'GAP');
  assert.equal(window.availableFromMs, BigInt(slot - 3_600_000));
  assert.match(window.lastError ?? '', /Unverified coverage/);
});
