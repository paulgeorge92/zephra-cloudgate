import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareDNSLog, CloudflareHTTPLog, CloudflareNetworkLog, CloudflareTunnel } from '../cloudflare/cloudflare.types';
import { LogsService } from '../logs/logs.service';
import { gatewayLogRetentionCutoff, pruneGatewayLogs } from '../logs/gateway-log-retention';
import { NotificationsService } from '../notifications/notifications.service';
import { GatewayNotificationService } from '../notifications/gateway-notification.service';
import { TelegramService } from '../notifications/telegram.service';
import { ServiceMonitorService } from '../notifications/service-monitor.service';
import { monitoredOrigin } from '../notifications/service-health';
import { readGatewayExportEvents } from '../logs/gateway-log-activity';
import { gatewayEventsCsv } from '../logs/gateway-log-export';
import { SmtpDeliveryError, SmtpService } from '../mail/smtp.service';
import { PrismaService } from '../prisma.service';
import { SetupService } from '../setup/setup.service';
import { CronService } from './cron.service';
import { saveDnsPage, saveGatewayLogCheckpoint, saveHttpPage, saveNetworkPage } from './gateway-log-storage';
import { claimGatewayLogWindow, completeGatewayLogWindow, renewGatewayLogWindow } from './gateway-log-windows';
import { GatewayDnsRankingJob } from './gateway-dns-ranking.job';
import { gatewayLogRange } from '../logs/gateway-log-range';
import { readDnsPolicyRanking, readRawDnsPolicyRanking, refreshDnsPolicyRankings } from '../logs/gateway-dns-ranking';

const epoch = 1_780_000_000;
const accountId = 'a'.repeat(32);
const dayMs = 86_400_000;
const daySeconds = dayMs / 1000;
const firstCutoff = new Date('2026-12-06T11:06:00.000Z');
const firstEnd = firstCutoff.getTime() / 1000;
const tables = { dns: 'CloudflareDNSLog', l4: 'CloudflareNetworkLog', http: 'CloudflareHTTPLog' } as const;
const keys = { dns: 'query_id', l4: 'session_id', http: 'request_id' } as const;
type LogCategory = keyof typeof tables;

async function fixture(t: TestContext) {
  const folder = mkdtempSync(path.join(tmpdir(), 'cloudgate-log-import-'));
  const databaseUrl = 'file:' + path.join(folder, 'test.db');
  const root = path.resolve(__dirname, '../../..');
  const env = { ...process.env, DATABASE_URL: databaseUrl };
  delete env.NODE_OPTIONS;
  const initialize = () => {
    const init = spawnSync(process.execPath, [path.join(root, 'scripts/init-sqlite.js')], { cwd: root, env, encoding: 'utf8', timeout: 10000 });
    assert.ifError(init.error);
    assert.equal(init.status, 0, init.stderr);
  };
  initialize();
  function openDatabase() {
    const previousUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databaseUrl;
    try { return new PrismaService(); }
    finally {
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
    }
  }
  const prisma = openDatabase();
  await prisma.$connect();
  t.after(async () => {
    await prisma.$disconnect();
    rmSync(folder, { recursive: true, force: true });
  });
  const config = new ConfigService();
  const notifications = new NotificationsService(prisma);
  const service = new CronService(config, new CloudflareService(prisma), prisma, notifications);
  await prisma.configuration.createMany({ data: [
    { name: 'cf_account_id', value: accountId }, { name: 'cf_email', value: 'admin@example.test' },
    { name: 'cf_global_api_key', value: 'test-only' },
  ] });
  return { prisma, service, initialize, openDatabase };
}

async function exampleLog(prisma: PrismaService, category: LogCategory, sourceId: string) {
  // Supply realistic empty values for required provider fields outside the assertions.
  const columns = await prisma.$queryRawUnsafe<{ name: string; type: string }[]>(`PRAGMA table_info("${tables[category]}")`);
  const fields = columns.filter(({ name }) => !['id', 'sourceAccountId', 'eventTimeMs'].includes(name)).map(({ name, type }) => {
    const value = type === 'DATETIME' ? epoch : type.startsWith('JSON') ? [] : type === 'BOOLEAN' ? false :
      type === 'INTEGER' ? 0 : '';
    return [name, value];
  });
  return { ...Object.fromEntries(fields), [keys[category]]: sourceId };
}

test('the scheduled job fires on the IST minute and stops when its module closes', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-12-06T11:05:59.500Z') });
  const config = new ConfigService();
  t.mock.method(config, 'get', () => undefined);
  const prisma = { configuration: { findFirst: async () => null } } as unknown as PrismaService;
  const cron = new CronService(config, {} as CloudflareService, prisma, {} as NotificationsService);
  const run = t.mock.method(cron, 'runCloudflare24HrLogs', async () => ({ status: 'success', message: 'Done' }));
  await cron.onModuleInit();
  t.mock.timers.tick(499);
  assert.equal(run.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(run.mock.callCount(), 1);
  await Promise.resolve();
  cron.onModuleDestroy();
  t.mock.timers.tick(86_400_000);
  assert.equal(run.mock.callCount(), 1);
});

test('DNS rankings catch up on startup and run at 01:00 and 13:00 IST on their own schedule', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-12-08T19:29:59.500Z') });
  const config = new ConfigService({ CRON_CLOUDFLARE_24HR_LOGS: 'invalid' });
  const prisma = { configuration: { findFirst: async () => null } } as unknown as PrismaService;
  const times: string[] = [];
  const rankings = { run: async (slot: Date) => { times.push(slot.toISOString()); return 'current'; } } as GatewayDnsRankingJob;
  const cron = new CronService(config, {} as CloudflareService, prisma, {} as NotificationsService, undefined, undefined, rankings);
  const imports = t.mock.method(cron, 'runCloudflare24HrLogs', async () => ({ status: 'success', message: 'Done' }));
  await cron.onModuleInit();
  assert.deepEqual(times, ['2026-12-08T07:30:00.000Z']);
  t.mock.timers.tick(500);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(dayMs / 2);
  assert.deepEqual(times, ['2026-12-08T07:30:00.000Z', '2026-12-08T19:30:00.000Z', '2026-12-09T07:30:00.000Z']);
  assert.equal(imports.mock.callCount(), 0);
  await cron.onModuleDestroy();
  t.mock.timers.tick(dayMs);
  assert.equal(times.length, 3);
});

test('DNS policy rankings match raw counts across snapshots, partial hours, late writes, and weeks without imports', async t => {
  const { prisma } = await fixture(t);
  const hourMs = 3_600_000;
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const base = await exampleLog(prisma, 'dns', 'rank');
  const policy = '8d29be50-7988-4025-b60d-6212a3026501';
  const blocked = (query_id: string, ms: number, policy_uuid = policy, decision = 'blockedRule') => ({
    ...base, query_id, datetime: (firstCutoff.getTime() + ms) / 1000, policy_uuid, decision,
  } as unknown as CloudflareDNSLog);
  const entries = [blocked('old-edge', -dayMs + 120_000), blocked('hour-a', -hourMs - 300_000, policy.replaceAll('-', '')),
    blocked('hour-b', -hourMs * 2), blocked('other', -hourMs, 'another-policy'), blocked('allow', -hourMs, policy, 'allowedRule'),
    blocked('end-edge', -60_000), blocked('future', 120_000), blocked('unattributed-policy', -hourMs, '')];
  assert.equal((await saveDnsPage(prisma, entries, accountId)).inserted, entries.length);
  await saveDnsPage(prisma, [blocked('different-account', -hourMs, policy)], 'b'.repeat(32));

  const refresh = () => refreshDnsPolicyRankings(prisma, accountId, new Date(), () => false);
  assert.equal(await refresh(), 'refreshed');
  assert.equal(await refresh(), 'current');
  const state = await prisma.gatewayDnsRankingRefresh.findUniqueOrThrow({ where: { accountId } });
  assert.equal(state.revision, state.publishedRevision);
  assert.deepEqual(JSON.parse(state.snapshots!).map((snapshot: { days: number }) => snapshot.days), [1, 7, 30, 365]);
  const first = await readDnsPolicyRanking(prisma, accountId, gatewayLogRange('1'));
  assert.deepEqual(first, [{ value: policy, count: 4 }, { value: 'another-policy', count: 1 }]);

  assert.equal((await saveDnsPage(prisma, [entries[0]], accountId)).duplicates, 1);
  assert.equal((await prisma.gatewayDnsRankingRefresh.findUniqueOrThrow({ where: { accountId } })).revision, state.revision);
  t.mock.timers.tick(60_000);
  assert.deepEqual(await readDnsPolicyRanking(prisma, accountId, gatewayLogRange('1')), first);
  t.mock.timers.tick(120_000);
  assert.deepEqual(await readDnsPolicyRanking(prisma, accountId, gatewayLogRange('1')), first);
  // A late event dirties a complete hour, so the answer is exact before the next scheduled run.
  await saveDnsPage(prisma, [blocked('late', -hourMs - 300_000)], accountId);
  assert.equal(await prisma.gatewayDnsRankingHour.count({ where: { accountId, counts: null } }) >= 1, true);
  const range = gatewayLogRange('1');
  assert.deepEqual(await readDnsPolicyRanking(prisma, accountId, range),
    [{ value: policy, count: 5 }, { value: 'another-policy', count: 1 }]);
  assert.deepEqual(await readDnsPolicyRanking(prisma, accountId, range), await readRawDnsPolicyRanking(prisma, accountId, range));
  const service = new LogsService(new CloudflareService(prisma), prisma);
  const analytics = await service.getAnalytics('dns', '1', undefined, { actions: 'Allow', part: 'rankings' });
  assert.deepEqual(analytics.rankings.find(({ kind }) => kind === 'policy')?.entries, []);

  t.mock.timers.tick(8 * dayMs);
  assert.equal(await refresh(), 'refreshed');
  assert.deepEqual(await readDnsPolicyRanking(prisma, accountId, gatewayLogRange('1')), []);
  assert.deepEqual(await readDnsPolicyRanking(prisma, accountId, gatewayLogRange('7')), []);
  const month = gatewayLogRange('30');
  assert.deepEqual(await readDnsPolicyRanking(prisma, accountId, month), await readRawDnsPolicyRanking(prisma, accountId, month));
  t.mock.timers.tick(357 * dayMs);
  const before = await prisma.gatewayDnsRankingRefresh.findUniqueOrThrow({ where: { accountId } });
  assert.ok(await pruneGatewayLogs(prisma) > 0);
  assert.ok((await prisma.gatewayDnsRankingRefresh.findUniqueOrThrow({ where: { accountId } })).revision > before.revision);
  const annual = gatewayLogRange('365');
  assert.deepEqual(await readDnsPolicyRanking(prisma, accountId, annual), await readRawDnsPolicyRanking(prisma, accountId, annual));
});

test('DNS ranking rebuild recovers completed hours after interruption and respects an active SQLite lease', async t => {
  const { prisma, openDatabase } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const base = await exampleLog(prisma, 'dns', 'resume-ranking');
  await saveDnsPage(prisma, [{ ...base, datetime: firstEnd - daySeconds, decision: 'Block', policy_uuid: 'policy' } as unknown as CloudflareDNSLog], accountId);
  let checks = 0;
  assert.equal(await refreshDnsPolicyRankings(prisma, accountId, firstCutoff, () => ++checks > 1), 'stopped');
  assert.equal(await prisma.gatewayDnsRankingHour.count({ where: { accountId, counts: { not: null } } }), 6);
  assert.equal((await prisma.gatewayDnsRankingRefresh.findUniqueOrThrow({ where: { accountId } })).snapshots, null);

  await prisma.gatewayDnsRankingRefresh.update({ where: { accountId }, data: { leaseToken: 'previous-process', leaseUntilMs: BigInt(Date.now() + 1_000) } });
  const restarted = openDatabase();
  try {
    assert.equal(await refreshDnsPolicyRankings(restarted, accountId, firstCutoff, () => false), 'busy');
    t.mock.timers.tick(1_000);
    assert.equal(await refreshDnsPolicyRankings(restarted, accountId, firstCutoff, () => false), 'refreshed');
    const range = gatewayLogRange('7');
    assert.deepEqual(await readDnsPolicyRanking(restarted, accountId, range), [{ value: 'policy', count: 1 }]);
    assert.equal((await restarted.gatewayDnsRankingRefresh.findUniqueOrThrow({ where: { accountId } })).leaseToken, null);
  } finally {
    await restarted.$disconnect();
  }
});

test('DNS inserts and retention roll back when ranking invalidation fails', async t => {
  const { prisma } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const base = await exampleLog(prisma, 'dns', 'original');
  const entry = { ...base, datetime: firstEnd - 1, policy_uuid: 'policy', decision: 'Block' } as unknown as CloudflareDNSLog;
  await saveDnsPage(prisma, [entry], accountId);
  const cutoff = new Date(firstEnd * 1000 + 365 * dayMs);
  const previous = await prisma.gatewayDnsRankingRefresh.findUniqueOrThrow({ where: { accountId } });
  await prisma.$executeRaw`CREATE TRIGGER fail_ranking_invalidation BEFORE UPDATE ON GatewayDnsRankingRefresh
    BEGIN SELECT RAISE(ABORT, 'test ranking save failed'); END`;

  await assert.rejects(saveDnsPage(prisma, [{ ...entry, query_id: 'failed' }], accountId), /SQLite could not save this log page/);
  await assert.rejects(pruneGatewayLogs(prisma, cutoff), /test ranking save failed/);
  assert.equal(await prisma.cloudflareDNSLog.count(), 1);
  assert.equal((await prisma.gatewayDnsRankingRefresh.findUniqueOrThrow({ where: { accountId } })).revision, previous.revision);
});

test('scheduled traffic windows persist each page and deduplicate across pages and repeated runs', async t => {
  const { prisma, service, initialize } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const dns = { ...await exampleLog(prisma, 'dns', 'query-a'), query: "example.test'host", query_category_ids: [42] };
  const l4 = { ...await exampleLog(prisma, 'l4', 'session-a'), application_ids: [17] };
  const http = { ...await exampleLog(prisma, 'http', 'request-a'), file_info: { f: ['report.pdf'] }, app_control_info: null };
  const seen: { category: LogCategory; page: number; from: number; to: number }[] = [];
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  axios.defaults.adapter = async config => {
    const suffix = config.url?.split('/gateway-analytics/activities').at(1);
    const category = suffix === '' ? 'dns' : suffix === '/l4' ? 'l4' : suffix === '/http' ? 'http' : assert.fail('Unexpected provider route');
    assert.equal(config.timeout, 15_000);
    const query = config.params as URLSearchParams;
    const page = Number(query.get('page'));
    seen.push({ category, page, from: Number(query.get('from')), to: Number(query.get('to')) });
    const logs = category === 'dns'
      ? (page === 1 ? [dns, dns] : page === 2 ? [dns, { ...dns, query_id: 'query-b' }] : [])
      : (page === 1 ? [category === 'l4' ? l4 : http] : []);
    return { config, status: 200, statusText: 'OK', headers: {}, data: { success: true, result: { logs }, errors: [], messages: [] } };
  };
  await service.runCloudflare24HrLogs();
  const firstRun = seen.splice(0);
  assert.equal(firstRun.length, 7);
  assert.ok(firstRun.every(({ from, to }) => to - from === 86_400 && to === firstRun[0].to));
  const storedDns = await prisma.cloudflareDNSLog.findUnique({ where: { query_id: 'query-a' } });
  assert.equal(storedDns?.query, dns.query);
  assert.equal(storedDns?.datetime.toISOString(), new Date(epoch * 1000).toISOString());
  assert.deepEqual(storedDns?.query_category_ids, [42]);
  assert.deepEqual((await prisma.cloudflareNetworkLog.findFirst())?.application_ids, [17]);
  assert.deepEqual((await prisma.cloudflareHTTPLog.findFirst())?.file_info, { f: ['report.pdf'] });
  assert.equal((await prisma.cloudflareHTTPLog.findFirst())?.app_control_info, null);

  initialize();
  t.mock.timers.tick(dayMs);
  await service.runCloudflare24HrLogs();
  assert.equal(await prisma.cloudflareDNSLog.count(), 2);
  assert.equal((await prisma.cloudflareDNSLog.findUnique({ where: { query_id: 'query-a' } }))?.id, storedDns?.id);
  assert.deepEqual((await prisma.logImportHistory.findMany()).map(history => history.status), ['SUCCESS', 'SUCCESS']);
  const messages = await prisma.notification.findMany();
  assert.ok(messages.some(notification => notification.message.includes('Saved 2 DNS, 1 Network, 1 HTTP logs. Skipped 2 duplicates.')));
  assert.ok(messages.some(notification => notification.message.includes('Saved 0 DNS, 0 Network, 0 HTTP logs. Skipped 6 duplicates.')));
});

function mockLogPages(t: TestContext, read: (category: LogCategory, page: number, from: number, to: number) => object) {
  const requests: { category: LogCategory; from: number; to: number }[] = [];
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  axios.defaults.adapter = async config => {
    const suffix = config.url?.split('/gateway-analytics/activities').at(1);
    const category = suffix === '' ? 'dns' : suffix === '/l4' ? 'l4' : suffix === '/http' ? 'http' : assert.fail('Unexpected provider route');
    const query = config.params as URLSearchParams;
    const from = Number(query.get('from'));
    const to = Number(query.get('to'));
    const page = Number(query.get('page'));
    if (page === 1) requests.push({ category, from, to });
    return { config, status: 200, statusText: 'OK', headers: {}, data: read(category, page, from, to) };
  };
  return requests;
}

const logPage = (logs: unknown[] = []) => ({ success: true, result: { logs } });

test('the next scheduled run retries only the failed window after restart and deduplicates its previously saved page', async t => {
  const { prisma, service, initialize, openDatabase } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const early = await exampleLog(prisma, 'l4', 'already-saved');
  const resumed = await exampleLog(prisma, 'l4', 'resumed-page');
  let retry = false;
  const requests = mockLogPages(t, (category, page, _from, to) => {
    if (category !== 'l4' || to !== firstEnd) return logPage();
    if (page === 1) return logPage([early]);
    if (page === 2) return retry ? logPage([resumed]) : { success: false };
    return logPage();
  });
  await service.runCloudflare24HrLogs();
  const firstWindows = await prisma.gatewayLogImportWindow.findMany({ orderBy: { category: 'asc' } });
  assert.deepEqual(firstWindows.map(window => [window.category, window.status, window.attempts]),
    [['dns', 'SUCCESS', 1], ['http', 'SUCCESS', 1], ['network', 'PENDING_RETRY', 1]]);
  assert.equal(await prisma.cloudflareNetworkLog.count(), 1);
  assert.match((await prisma.notification.findFirst())?.message ?? '', /Network window .* IST will retry on the next scheduled run/);
  requests.length = 0;
  await service.runCloudflare24HrLogs(firstCutoff);
  assert.deepEqual(requests, [], 'a second invocation of the same scheduled minute cannot consume the retry');

  retry = true;
  initialize();
  t.mock.timers.tick(dayMs);
  const restarted = openDatabase();
  try {
    const cron = new CronService(new ConfigService(), new CloudflareService(restarted), restarted, new NotificationsService(restarted));
    await cron.runCloudflare24HrLogs();
    assert.deepEqual(requests, [
      { category: 'dns', from: firstEnd, to: firstEnd + daySeconds },
      { category: 'l4', from: firstEnd - daySeconds, to: firstEnd },
      { category: 'l4', from: firstEnd, to: firstEnd + daySeconds },
      { category: 'http', from: firstEnd, to: firstEnd + daySeconds },
    ]);
    assert.equal(await restarted.cloudflareNetworkLog.count(), 2);
    assert.equal(await restarted.gatewayLogImportWindow.count({ where: { category: 'network', attempts: 2, status: 'SUCCESS' } }), 1);
    const history = await restarted.logImportHistory.findFirst({ orderBy: { started_at: 'desc' } });
    assert.equal(history?.status, 'SUCCESS');
    assert.match(history?.message ?? '', /Saved 0 DNS, 1 Network, 0 HTTP logs. Skipped 1 duplicates./);
  } finally {
    await restarted.$disconnect();
  }
});

test('a second failure skips the exact window, preserves the last success, and advances the category', async t => {
  const { prisma, service } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const previous = new Date(firstCutoff.getTime() - dayMs);
  await saveGatewayLogCheckpoint(prisma, accountId, 'dns', previous, previous);
  const requests = mockLogPages(t, (category, _page, _from, to) =>
    category === 'dns' && to <= firstEnd + daySeconds ? { success: false } : logPage());
  await service.runCloudflare24HrLogs();
  requests.length = 0;
  t.mock.timers.tick(dayMs);
  await service.runCloudflare24HrLogs();
  assert.deepEqual(requests, [
    { category: 'dns', from: firstEnd - daySeconds, to: firstEnd },
    { category: 'dns', from: firstEnd, to: firstEnd + daySeconds },
    { category: 'l4', from: firstEnd, to: firstEnd + daySeconds },
    { category: 'http', from: firstEnd, to: firstEnd + daySeconds },
  ]);
  const dnsWindows = await prisma.gatewayLogImportWindow.findMany({ where: { category: 'dns' }, orderBy: { windowStart: 'asc' } });
  assert.deepEqual(dnsWindows.map(window => [window.status, window.attempts]), [['SKIPPED', 2], ['PENDING_RETRY', 1]]);
  const checkpoint = await prisma.gatewayLogCheckpoint.findUnique({ where: { accountId_category: { accountId, category: 'dns' } } });
  assert.equal(checkpoint?.lastSuccessfulFetchAt.toISOString(), previous.toISOString());
  const notification = await prisma.notification.findFirst({ orderBy: { createdAt: 'desc' } });
  assert.match(notification?.message ?? '', /DNS window from .* IST to .* IST was skipped after its retry failed/);
  assert.deepEqual((notification?.metadata as { windows: unknown[] }).windows[0], {
    category: 'dns', from: previous.toISOString(), to: firstCutoff.toISOString(), attempts: 2, status: 'SKIPPED',
  });
  const timeline = await new LogsService(new CloudflareService(prisma), prisma).getImportHistory();
  assert.equal(timeline.runs[0].trigger, 'scheduled');
  assert.deepEqual(timeline.runs.map(run => run.windows.filter(window => window.category === 'dns').map(window =>
    [window.from, window.to, window.attempts, window.status])), [
    [[previous.toISOString(), firstCutoff.toISOString(), 2, 'skipped'],
      [firstCutoff.toISOString(), new Date(firstCutoff.getTime() + dayMs).toISOString(), 1, 'pendingRetry']],
    [[previous.toISOString(), firstCutoff.toISOString(), 1, 'pendingRetry']],
  ]);
  assert.match(timeline.runs[0].windows.find(window => window.status === 'skipped')?.reason ?? '', /incomplete log page/);

  requests.length = 0;
  t.mock.timers.tick(dayMs);
  await service.runCloudflare24HrLogs();
  assert.equal(requests.filter(({ category }) => category === 'dns').some(({ to }) => to === firstEnd), false);
  assert.equal(await prisma.gatewayLogImportWindow.count({ where: { category: 'dns', status: 'SKIPPED' } }), 2);
  assert.equal((await prisma.gatewayLogCheckpoint.findUnique({
    where: { accountId_category: { accountId, category: 'dns' } },
  }))?.windowEnd.getTime(), firstCutoff.getTime() + 2 * dayMs);
});

test('catch-up walks each category boundary in contiguous windows with bounded work per scheduled run', async t => {
  const { prisma, service } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const oldDnsEnd = new Date(firstCutoff.getTime() - 10 * dayMs);
  const oldNetworkEnd = new Date(firstCutoff.getTime() - dayMs / 2);
  await saveGatewayLogCheckpoint(prisma, accountId, 'dns', oldDnsEnd, oldDnsEnd);
  await saveGatewayLogCheckpoint(prisma, accountId, 'network', oldNetworkEnd, oldNetworkEnd);
  const requests = mockLogPages(t, () => logPage());
  await service.runCloudflare24HrLogs();
  const dns = requests.filter(request => request.category === 'dns');
  assert.equal(dns.length, 7);
  dns.forEach(({ from, to }, index) => {
    assert.equal(from, (oldDnsEnd.getTime() + index * dayMs) / 1000);
    assert.equal(to - from, daySeconds);
  });
  assert.deepEqual(requests.filter(request => request.category !== 'dns'), [
    { category: 'l4', from: oldNetworkEnd.getTime() / 1000, to: firstEnd },
    { category: 'http', from: firstEnd - daySeconds, to: firstEnd },
  ]);
  assert.match((await prisma.logImportHistory.findFirst())?.message ?? '', /DNS catch-up will continue on the next scheduled run/);
});

test('an interrupted window cannot be claimed concurrently and consumes at most one retry', async t => {
  const { prisma, openDatabase } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const second = openDatabase();
  try {
    const overlapping = await Promise.all([
      claimGatewayLogWindow(prisma, accountId, 'network', firstCutoff, 'overlap-one'),
      claimGatewayLogWindow(second, accountId, 'network', new Date(firstCutoff.getTime() + 1000), 'overlap-two'),
    ]);
    assert.equal(overlapping.filter(claim => claim?.status === 'claimed').length, 1);
    assert.equal(await prisma.gatewayLogImportWindow.count({ where: { category: 'network' } }), 1);
    const initial = await claimGatewayLogWindow(prisma, accountId, 'http', firstCutoff, 'run-one');
    assert.ok(initial?.status === 'claimed');
    const laterCutoff = new Date(firstCutoff.getTime() + 1000);
    assert.equal(await claimGatewayLogWindow(second, accountId, 'http', laterCutoff, 'run-two'), null);
    t.mock.timers.tick(4 * 60 * 1000);
    const retry = await claimGatewayLogWindow(second, accountId, 'http', new Date(), 'run-two');
    assert.ok(retry?.status === 'claimed' && retry.window.attempts === 2);
    assert.equal(retry.window.windowEnd.toISOString(), initial.window.windowEnd.toISOString());
    await assert.rejects(renewGatewayLogWindow(prisma, initial.window), /window changed/);
    await assert.rejects(completeGatewayLogWindow(prisma, initial.window), /window changed/);
    t.mock.timers.tick(4 * 60 * 1000);
    const expired = await claimGatewayLogWindow(prisma, accountId, 'http', new Date(), 'run-three');
    assert.equal(expired?.status, 'skipped');
    assert.equal(await prisma.gatewayLogImportWindow.count({ where: { category: 'http', status: 'SKIPPED', attempts: 2 } }), 1);
    assert.equal(await prisma.gatewayLogCheckpoint.count(), 0);
  } finally {
    await second.$disconnect();
  }
});

test('failed log pages preserve earlier rows and other categories while the run reports a failure', async t => {
  const { prisma, service } = await fixture(t);
  const previousWindow = new Date('2026-05-01T00:00:00.000Z');
  const previousFetch = new Date('2026-05-01T00:02:00.000Z');
  await saveGatewayLogCheckpoint(prisma, accountId, 'dns', previousWindow, previousFetch);
  await saveGatewayLogCheckpoint(prisma, accountId, 'network', previousWindow, previousFetch);
  const dns = await exampleLog(prisma, 'dns', 'query-a');
  const http = await exampleLog(prisma, 'http', 'request-a');
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  axios.defaults.adapter = async config => {
    const suffix = config.url?.split('/gateway-analytics/activities').at(1);
    const page = Number((config.params as URLSearchParams).get('page'));
    const logs = suffix === '' ? [dns] : suffix === '/http' && page === 1 ? [http] : [];
    const response = suffix === '/l4' ? { success: false, errors: [{ message: 'sensitive diagnostic' }] } : { success: true, result: { logs } };
    return { config, status: 200, statusText: 'OK', headers: {}, data: response };
  };
  await service.runCloudflare24HrLogs();
  assert.equal(await prisma.cloudflareDNSLog.count(), 1);
  assert.equal(await prisma.cloudflareHTTPLog.count(), 1);
  const history = await prisma.logImportHistory.findFirst();
  assert.equal(history?.status, 'FAILED');
  assert.ok(history?.completed_at);
  assert.match(history?.message ?? '', /DNS logs, page 2.*repeated.*Network logs, page 1.*incomplete/);
  assert.equal((await prisma.notification.findFirst())?.message, history?.message);
  assert.doesNotMatch(history?.message ?? '', /sensitive diagnostic/);
  const getCheckpoint = (category: string) => prisma.gatewayLogCheckpoint.findUnique({
    where: { accountId_category: { accountId, category } },
  });
  assert.deepEqual((await getCheckpoint('dns'))?.windowEnd, previousWindow);
  assert.deepEqual((await getCheckpoint('network'))?.lastSuccessfulFetchAt, previousFetch);
  const httpCheckpoint = await getCheckpoint('http');
  assert.ok(httpCheckpoint && httpCheckpoint.windowEnd > previousWindow && httpCheckpoint.lastSuccessfulFetchAt >= httpCheckpoint.windowEnd);
});

test('empty successful fetches persist separate account checkpoints through restart and older windows cannot overwrite them', async t => {
  const { prisma, service, initialize, openDatabase } = await fixture(t);
  const otherAccount = 'b'.repeat(32);
  const old = new Date('2026-05-01T00:00:00.000Z');
  await saveGatewayLogCheckpoint(prisma, otherAccount, 'dns', old, old);
  const logs = new LogsService(new CloudflareService(prisma), prisma);
  assert.deepEqual((await logs.getImportStatus()).map(status => status.lastSuccessfulFetchAt), [null, null, null]);
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  axios.defaults.adapter = async config => ({
    config, status: 200, statusText: 'OK', headers: {}, data: { success: true, result: { logs: [] } },
  });
  await service.runCloudflare24HrLogs();
  const beforeRestart = await logs.getImportStatus();
  assert.deepEqual(beforeRestart.map(status => status.category), ['dns', 'network', 'http']);
  assert.ok(beforeRestart.every(status => status.windowEnd && status.lastSuccessfulFetchAt));
  assert.equal(new Set(beforeRestart.map(status => status.windowEnd)).size, 1);

  await saveGatewayLogCheckpoint(prisma, accountId, 'dns', old, new Date('2099-06-01T00:00:00.000Z'));
  initialize();
  const restarted = openDatabase();
  try {
    const reloaded = new LogsService(new CloudflareService(restarted), restarted);
    assert.deepEqual(await reloaded.getImportStatus(), beforeRestart);
    assert.equal(await restarted.gatewayLogCheckpoint.count(), 4);
  } finally {
    await restarted.$disconnect();
  }
});

test('a database failure rolls back every SQL batch of its log page and concurrent duplicate writes remain safe', async t => {
  const { prisma } = await fixture(t);
  const http = await exampleLog(prisma, 'http', 'request');
  const dns = await exampleLog(prisma, 'dns', 'query') as unknown as CloudflareDNSLog;
  await prisma.$executeRaw`CREATE TRIGGER abort_log BEFORE INSERT ON CloudflareHTTPLog
    WHEN NEW.request_id = 'request-19' BEGIN SELECT RAISE(ABORT, 'blocked row'); END`;
  const page = Array.from({ length: 20 }, (_, index) => ({ ...http, request_id: `request-${index}` })) as unknown as CloudflareHTTPLog[];
  await assert.rejects(saveHttpPage(prisma, page, accountId), /SQLite could not save this log page/);
  assert.equal(await prisma.cloudflareHTTPLog.count(), 0);
  const writes = await Promise.all([saveDnsPage(prisma, [dns], accountId), saveDnsPage(prisma, [dns], accountId)]);
  assert.equal(writes.reduce((sum, write) => sum + write.inserted, 0), 1);
  assert.equal(writes.reduce((sum, write) => sum + write.duplicates, 0), 1);
});

test('retention runs at midnight IST even when the import schedule is invalid', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-12-06T18:29:59.990Z') });
  const config = new ConfigService();
  t.mock.method(config, 'get', () => 'invalid');
  const prisma = { $executeRaw: async () => 0, $queryRaw: async () => [], configuration: { findFirst: async () => null },
    $transaction: <T>(run: (tx: { $queryRaw: () => Promise<never[]> }) => Promise<T>): Promise<T> => run(prisma) };
  const remove = t.mock.method(prisma, '$executeRaw');
  const removeDns = t.mock.method(prisma, '$queryRaw');
  const cron = new CronService(config, {} as CloudflareService, prisma as unknown as PrismaService, {} as NotificationsService);
  t.after(() => cron.onModuleDestroy());
  await cron.onModuleInit();
  t.mock.timers.tick(9);
  assert.equal(remove.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(removeDns.mock.callCount(), 1);
  assert.equal(remove.mock.callCount(), 2);
});

test('manual fetch starts immediately, shares the running import, and leaves pending retries for the scheduler', async t => {
  const { prisma, service } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const attempt = await claimGatewayLogWindow(prisma, accountId, 'dns', new Date(firstCutoff.getTime() - dayMs), 'previous');
  assert.ok(attempt?.status === 'claimed');
  await prisma.gatewayLogImportWindow.updateMany({ where: { runId: 'previous' }, data: { status: 'PENDING_RETRY', leaseUntil: null } });
  const providerCalls: string[] = [];
  const current = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = current; });
  axios.defaults.adapter = async config => {
    providerCalls.push(config.url ?? '');
    return { config, status: 200, statusText: 'OK', headers: {}, data: { success: true, result: { logs: [] } } };
  };
  const first = service.startManualImport();
  assert.ok(first.started && first.run?.status === 'running');
  assert.deepEqual(service.startManualImport(), { started: false, run: first.run });
  for (let attemptIndex = 0; service.getRunStatus()?.status === 'running' && attemptIndex < 100; attemptIndex += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const result = service.getRunStatus();
  assert.ok(result?.status === 'success');
  assert.match(result.message, /DNS has an unfinished window/);
  assert.equal(providerCalls.length, 2);
  assert.deepEqual(await prisma.gatewayLogImportWindow.findFirst({ where: { category: 'dns' }, select: { status: true, attempts: true } }),
    { status: 'PENDING_RETRY', attempts: 1 });
  assert.equal(await prisma.gatewayLogCheckpoint.count(), 2);
  assert.equal(await prisma.logImportHistory.count(), 1);
  const history = await new LogsService(new CloudflareService(prisma), prisma).getImportHistory();
  assert.equal(history.runs[0].id, first.run.id);
  assert.equal(history.runs[0].trigger, 'manual');
  assert.equal(history.runs[0].status, 'success');
});

test('saving the schedule replaces the active timer, survives restart, and rejects impossible expressions', async t => {
  const { prisma, service } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-12-06T11:05:59.500Z') });
  const run = t.mock.method(service, 'runCloudflare24HrLogs', async () => ({ status: 'success', message: 'Done' }));
  t.after(() => service.onModuleDestroy());
  await service.onModuleInit();
  assert.equal(service.getSchedule().source, 'default');
  await assert.rejects(service.saveSchedule('0 0 31 2 *'), /valid run time/);
  assert.equal(service.getSchedule().expression, '36 16 * * *');
  const saved = await service.saveSchedule(' 37  16 * * * ');
  assert.deepEqual(saved, { source: 'saved', expression: '37 16 * * *', nextRunAt: '2026-12-06T11:07:00.000Z' });
  t.mock.timers.tick(500);
  assert.equal(run.mock.callCount(), 0);
  t.mock.timers.tick(60_000);
  assert.equal(run.mock.callCount(), 1);
  const rebooted = new CronService(new ConfigService({ CRON_CLOUDFLARE_24HR_LOGS: '15 12 * * *' }),
    {} as CloudflareService, prisma, {} as NotificationsService);
  t.after(() => rebooted.onModuleDestroy());
  await rebooted.onModuleInit();
  assert.deepEqual(rebooted.getSchedule(), { ...saved, nextRunAt: '2026-12-07T11:07:00.000Z' });
});

test('retention keeps the exact 365-day boundary, rejects expired imports, and prunes all three tables in batches', async t => {
  const { prisma } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const cutoffMs = gatewayLogRetentionCutoff();
  const boundary = Number(cutoffMs) / 1000;
  const dns = { ...await exampleLog(prisma, 'dns', 'boundary-dns'), datetime: boundary } as unknown as CloudflareDNSLog;
  const http = { ...await exampleLog(prisma, 'http', 'boundary-http'), datetime: boundary } as unknown as CloudflareHTTPLog;
  const network = { ...await exampleLog(prisma, 'l4', 'boundary-network'), datetime: boundary } as unknown as CloudflareNetworkLog;
  assert.deepEqual(await saveDnsPage(prisma, [
    { ...dns, query_id: 'expired-before-save', datetime: boundary - 1 }, dns,
  ], accountId), { inserted: 1, duplicates: 0, expired: 1 });
  await saveHttpPage(prisma, [http, { ...http, request_id: 'expired-http' }], accountId);
  await saveNetworkPage(prisma, [network, { ...network, session_id: 'expired-network' }], accountId);
  await saveDnsPage(prisma, Array.from({ length: 1001 }, (_, index) => ({ ...dns, query_id: `expired-dns-${index}` })), accountId);
  await saveDnsPage(prisma, [{ ...dns, query_id: 'legacy-unknown-date' }], accountId);
  const past = cutoffMs - 1n;
  await prisma.cloudflareDNSLog.updateMany({ where: { query_id: { startsWith: 'expired-dns-' } }, data: { eventTimeMs: past, sourceAccountId: null } });
  await prisma.cloudflareDNSLog.update({ where: { query_id: 'legacy-unknown-date' }, data: { eventTimeMs: null, sourceAccountId: null } });
  await prisma.cloudflareHTTPLog.update({ where: { request_id: 'expired-http' }, data: { eventTimeMs: past } });
  await prisma.cloudflareNetworkLog.update({ where: { session_id: 'expired-network' }, data: { eventTimeMs: past } });

  const logs = new LogsService(new CloudflareService(prisma), prisma);
  assert.equal((await logs.getEvents('dns')).events.length, 1);
  assert.equal(await pruneGatewayLogs(prisma), 1003);
  assert.equal(await pruneGatewayLogs(prisma), 0);
  assert.deepEqual((await prisma.cloudflareDNSLog.findMany({ orderBy: { query_id: 'asc' } })).map(row => row.query_id), [
    'boundary-dns', 'legacy-unknown-date',
  ]);
  assert.equal((await prisma.cloudflareHTTPLog.findFirst())?.request_id, 'boundary-http');
  assert.equal((await prisma.cloudflareNetworkLog.findFirst())?.session_id, 'boundary-network');
  assert.equal((await prisma.cloudflareNetworkLog.findFirst())?.eventTimeMs, cutoffMs);
});

test('activity reads distinct pages across tied timestamps and returns only approved fields for the configured account', async t => {
  const { prisma } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const time = firstEnd - 1;
  const dns = {
    ...await exampleLog(prisma, 'dns', 'dns'), datetime: time, query: 'example.test',
    query_type: 'AAAA', protocol: 'DOH', blocked: true, email: 'test@example.test', source_ip: 'secret-source',
  } as unknown as CloudflareDNSLog;
  const http = {
    ...await exampleLog(prisma, 'http', 'http'), datetime: time, http_host: 'example.test:444',
    http_method_name: 'GET', http_status_code: 200, action_name: 'allow',
    source_ip: 'secret-source', url: 'https://name:password@example.test/private?token=secret-token&tag=1#secret-fragment', added_headers: ['secret-header'],
    uploaded_file_names: ['secret-file'], dlp_match_context: 'secret-dlp', gen_ai_prompt_request: 'secret-prompt',
  } as unknown as CloudflareHTTPLog;
  const network = {
    ...await exampleLog(prisma, 'l4', 'network'), datetime: time, sni: 'network.example.test',
    destination_ip: '192.0.2.42', destination_port: 443, source_ip: 'secret-source', transport: 'tcp', action_name: 'block',
    detected_protocol: 'TLS', rule_id: 'network-policy', device_id: 'test-device',
  } as unknown as CloudflareNetworkLog;
  await saveDnsPage(prisma, Array.from({ length: 53 }, (_, index) => ({ ...dns, query_id: `dns-${index}` })), accountId);
  await saveDnsPage(prisma, [{ ...dns, query_id: 'other-dns', query: 'other-account.test' }], 'b'.repeat(32));
  await saveDnsPage(prisma, [{ ...dns, query_id: 'legacy-dns', query: 'legacy.test' }], accountId);
  await prisma.cloudflareDNSLog.update({ where: { query_id: 'legacy-dns' }, data: { sourceAccountId: null } });
  await saveNetworkPage(prisma, [network], accountId);
  await saveHttpPage(prisma, [http, { ...http, request_id: 'invalid-host', http_host: http.url as string }], accountId);

  const logs = new LogsService(new CloudflareService(prisma), prisma);
  const first = await logs.getEvents('dns');
  assert.equal(first.events.length, 50);
  assert.ok(first.nextCursor);
  const second = await logs.getEvents('dns', first.nextCursor);
  assert.equal(second.events.length, 3);
  assert.equal(second.nextCursor, null);
  const events = [...first.events, ...second.events];
  assert.equal(new Set(events.map(event => event.id)).size, 53);
  assert.ok(events.every(event => event.category === 'dns' && event.name === 'example.test' && event.decision === 'Block'));
  assert.equal(events[0].observedAt, new Date(time * 1000).toISOString());
  assert.doesNotMatch(JSON.stringify(events), /secret|legacy|other-account/);
  const [networkEvent] = (await logs.getEvents('network')).events;
  assert.deepEqual({ ...networkEvent, id: 'ignored' }, {
    id: 'ignored', category: 'network', observedAt: events[0].observedAt, email: null, decision: 'Block',
    policyId: 'network-policy', deviceId: 'test-device', country: null,
    hostname: 'network.example.test', destinationIp: '192.0.2.42', destinationPort: 443, protocol: 'tcp', detectedProtocol: 'TLS',
  });
  const { events: httpEvents } = await logs.getEvents('http');
  assert.deepEqual(httpEvents.map(event => event.category === 'http' && event.hostname).sort(), ['example.test:444', null]);
  assert.ok(httpEvents.every(event => event.category === 'http' && event.url === 'https://example.test/private'));
  assert.doesNotMatch(JSON.stringify(httpEvents), /secret|password|token|source_ip|dlp/i);
  const detail = await logs.getEventDetail('http', httpEvents[0].id);
  assert.equal(detail.fields.url, http.url);
  assert.equal(detail.fields.source_ip, 'secret-source');
  assert.equal(detail.fields.gen_ai_prompt_request, 'secret-prompt');
  assert.equal(detail.fields.dlp_match_context, 'secret-dlp');
  assert.equal((await logs.getEventDetail('network', networkEvent.id)).fields.detected_protocol, 'TLS');
  assert.equal((await logs.getEventDetail('dns', events[0].id)).fields.query, 'example.test');
  await assert.rejects(logs.getEventDetail('dns', httpEvents[0].id), /unavailable/);
  await assert.rejects(logs.getEvents('audit'), /Choose DNS, Network, or HTTP/);
  await assert.rejects(logs.getEvents('http', first.nextCursor), /Invalid Gateway event cursor/);
  await assert.rejects(logs.getEvents('dns', 'invalid'), /Invalid log cursor/);
  await prisma.configuration.updateMany({ where: { name: 'cf_account_id' }, data: { value: 'b'.repeat(32) } });
  assert.equal((await logs.getEvents('dns')).events.length, 1);
  assert.equal((await logs.getEvents('network')).events.length, 0);
  await assert.rejects(logs.getEventDetail('http', httpEvents[0].id), /unavailable/);
});

test('date ranges scope the activity and analytics, normalize provider actions, and mark incomplete coverage', async t => {
  const { prisma } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const end = Date.parse('2026-12-06T04:30:00.000Z');
  const start = end - dayMs;
  const hour = 3_600_000;
  const row = {
    ...await exampleLog(prisma, 'dns', 'base'), email: 'Example@Example.test', policy_uuid: 'dns-policy',
    query: 'Example.test.', src_country: 'IN', device_id: 'device-id',
  } as unknown as CloudflareDNSLog;
  const dns = (id: string, time: number, decision: string) => ({ ...row, query_id: id, datetime: time / 1000, decision });
  await saveDnsPage(prisma, [
    dns('allow-0', start, 'allowedOnNoPolicyMatch'),
    dns('allow-1', start + 1000, 'allowedRule'),
    dns('block-0', start + hour, 'blockedRule'),
    dns('override-0', start + hour + 2000, 'overrideApplied'),
    dns('safe-search-0', start + hour + 3000, 'overrideForSafeSearch'),
    dns('after-end', end, 'blockedRule'),
    dns('before-start', start - 1000, 'blockedRule'),
  ], accountId);
  await saveDnsPage(prisma, [dns('other-account', start + 3000, 'blockedRule')], 'b'.repeat(32));
  await prisma.gatewayLogImportWindow.createMany({ data: [
    { accountId, category: 'dns', status: 'SUCCESS', attempts: 1, runId: 'first', cycleAt: new Date(end),
      windowStart: new Date(start), windowEnd: new Date(start + hour + hour / 2) },
    { accountId, category: 'dns', status: 'SKIPPED', attempts: 2, runId: 'failed', cycleAt: new Date(end),
      windowStart: new Date(start + hour + hour / 2), windowEnd: new Date(start + hour * 2) },
    { accountId, category: 'dns', status: 'SUCCESS', attempts: 1, runId: 'empty', cycleAt: new Date(end),
      windowStart: new Date(start + hour * 2), windowEnd: new Date(start + hour * 3) },
    { accountId: 'b'.repeat(32), category: 'dns', status: 'SUCCESS', attempts: 1, runId: 'other', cycleAt: new Date(end),
      windowStart: new Date(start + hour * 3), windowEnd: new Date(end) },
  ] });

  const logs = new LogsService(new CloudflareService(prisma), prisma);
  const result = await logs.getAnalytics('dns', '1', String(end));
  assert.equal(result.series[0].total, 5);
  const buckets = result.series[0].buckets;
  assert.equal(buckets.length, 24);
  assert.equal(buckets[0].from, new Date(start).toISOString());
  assert.deepEqual(buckets.slice(0, 4).map(bucket => [bucket.coverage, bucket.actions]), [
    ['complete', { Allow: 2 }],
    ['partial', { Block: 1, Override: 1, 'Safe Search': 1 }],
    ['complete', {}],
    ['unknown', {}],
  ]);
  assert.deepEqual(result.rankings.find(row => row.kind === 'blockedTarget')?.entries, [{ value: 'example.test', count: 1 }]);
  assert.deepEqual(result.rankings.find(row => row.kind === 'blockedUser')?.entries, [{ value: 'example@example.test', count: 1 }]);
  assert.deepEqual(result.rankings.find(row => row.kind === 'device')?.entries, [{ value: 'device-id', count: 5 }]);
  assert.deepEqual((await logs.getEvents('dns', undefined, '1', String(end))).events.map(item => item.decision),
    ['Safe Search', 'Override', 'Block', 'Allow', 'Allow']);
  const overview = await logs.getAnalytics('overview', '1', String(end));
  assert.deepEqual(overview.series.map(item => [item.category, item.total]), [['dns', 5], ['network', 0], ['http', 0]]);
  const { from, to, series, rankings } = overview;
  assert.deepEqual(await logs.getTotals({ days: '1', until: String(end) }), {
    from, to, categories: [
      { category: 'dns', total: 5, blocked: 1 },
      { category: 'network', total: 0, blocked: 0 },
      { category: 'http', total: 0, blocked: 0 },
    ],
  });
  assert.deepEqual(await logs.getAnalytics('overview', '1', String(end), { part: 'series' }), { from, to, series, rankings: [] });
  assert.deepEqual(await logs.getAnalytics('overview', '1', String(end), { part: 'rankings' }), { from, to, series: [], rankings });
  await assert.rejects(logs.getAnalytics('dns', '400', String(end)), /Invalid Gateway log date range/);
  await assert.rejects(logs.getEvents('dns', undefined, '1', 'NaN'), /Invalid Gateway log end time/);
});

test('traffic filters agree with analytics and hostname and domain groups drill down to the exact events', async t => {
  const { prisma } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const dns = {
    ...await exampleLog(prisma, 'dns', 'dns-group'), datetime: firstEnd - 60, decision: 'blockedRule', email: ' User@Example.test ',
  } as unknown as CloudflareDNSLog;
  const row = (query_id: string, target: string, extra: Partial<CloudflareDNSLog> = {}) => ({ ...dns, query_id, query: target, ...extra });
  await saveDnsPage(prisma, [
    row('a', 'A.example.co.uk.'), row('b', 'b.example.co.uk'),
    row('example-allowed', 'c.example.co.uk', { decision: 'allowedRule' }),
    row('example-other-user', 'd.example.co.uk', { email: 'another@example.test' }),
    row('outside-period', 'old.example.co.uk', { datetime: firstEnd - 2 * daySeconds }),
    row('hosted-site', 'one.owner.blogspot.com'),
    row('hosted-service', 'blogspot.com'),
    row('other-hosted-site', 'other.blogspot.com'),
    row('google-spot', 'spot-pa.googleapis.com'),
    row('google-drive', 'drive.googleapis.com'),
    row('missing-hostname', ''),
    ...Array.from({ length: 26 }, (_, index) => row(`extra-${index}`, `host-${index}.example.test`)),
  ], accountId);
  await saveDnsPage(prisma, [row('outside-account', 'e.example.co.uk')], 'b'.repeat(32));
  await saveNetworkPage(prisma, [{
    ...await exampleLog(prisma, 'l4', 'net-group'), datetime: firstEnd - 60,
    sni: '', destination_ip: '2001:0db8::1', action_name: 'allow',
  } as unknown as CloudflareNetworkLog], accountId);
  await saveNetworkPage(prisma, [{
    ...await exampleLog(prisma, 'l4', 'network-google'), datetime: firstEnd - 60,
    sni: 'spot-pa.googleapis.com', action_name: 'allow',
  } as unknown as CloudflareNetworkLog], accountId);
  await saveHttpPage(prisma, [{
    ...await exampleLog(prisma, 'http', 'http-google'), datetime: firstEnd - 60,
    http_host: 'spot-pa.googleapis.com', action_name: 'allow',
  } as unknown as CloudflareHTTPLog], accountId);
  const { id: networkId } = await prisma.cloudflareNetworkLog.findUniqueOrThrow({ where: { session_id: 'net-group' } });

  const logs = new LogsService(new CloudflareService(prisma), prisma);
  const query = { days: '1', until: String(firstCutoff.getTime()), actions: 'Block', email: 'user@example.test' };
  const analytics = await logs.getAnalytics('dns', query.days, query.until, query);
  const listed = await logs.getEvents('dns', undefined, query.days, query.until, query);
  assert.equal(analytics.series[0].total, listed.events.length);
  assert.equal(listed.events.length, 34);
  const totals = await logs.getTotals(query);
  assert.equal(totals.from, analytics.from);
  assert.equal(totals.to, analytics.to);
  assert.deepEqual(totals.categories[0], { category: 'dns', total: 34, blocked: 34 });
  assert.deepEqual((await logs.getTotals({ ...query, actions: 'Allow' })).categories[0], { category: 'dns', total: 1, blocked: 0 });
  assert.ok(listed.events.every(event => event.decision === 'Block'));
  assert.ok(analytics.rankings.find(rank => rank.kind === 'blockedUser')?.entries.every(entry => entry.value === 'user@example.test'));

  const grouped = await logs.getGroups('dns', { ...query, grouping: 'domain' });
  assert.deepEqual(grouped.groups.map(group => [group.key, group.count, group.blockedCount]),
    [['example.test', 26, 26], ['blogspot.com', 3, 3], ['example.co.uk', 2, 2], ['googleapis.com', 2, 2], ['', 1, 1]]);
  for (const group of grouped.groups) {
    assert.equal((await logs.getEvents('dns', undefined, query.days, query.until, { ...query, grouping: 'domain', group: group.key })).events.length, group.count);
  }
  const drill = await logs.getEvents('dns', undefined, query.days, query.until, { ...query, grouping: 'domain', group: 'example.co.uk' });
  assert.deepEqual(drill.events.map(event => event.category === 'dns' && event.name).sort(), ['A.example.co.uk.', 'b.example.co.uk']);
  const exportQuery = { ...query, grouping: 'domain', group: 'example.co.uk', columns: 'query,action,email' };
  const csv = await logs.exportEvents('dns', exportQuery);
  assert.equal(csv.filename, 'gateway-dns.csv');
  assert.deepEqual(csv.data.toString().trim().split('\r\n').sort(), [
    '"A.example.co.uk.","Block","User@Example.test"',
    '"Query","Action","Email"',
    '"b.example.co.uk","Block","User@Example.test"',
  ]);
  const googleCsv = await logs.exportEvents('dns', { ...exportQuery, group: 'googleapis.com', columns: 'query' });
  assert.deepEqual(googleCsv.data.toString().trim().split('\r\n').sort(), [
    '"Query"', '"drive.googleapis.com"', '"spot-pa.googleapis.com"',
  ]);
  await assert.rejects(logs.exportEvents('dns', { ...exportQuery, days: '90' }), /30 days or less/);
  await assert.rejects(logs.exportEvents('dns', { ...exportQuery, columns: 'query,source_ip' }), /Invalid Gateway export columns/);
  await assert.rejects(readGatewayExportEvents(prisma, accountId, 'dns', { group: { mode: 'domain', key: 'example.co.uk' } }, 1),
    /exceeds 1 rows/);
  const hosts = await logs.getGroups('dns', { ...query, grouping: 'hostname' });
  assert.equal(hosts.groups.length, 25);
  assert.ok(hosts.nextCursor);
  const next = await logs.getGroups('dns', { ...query, grouping: 'hostname', cursor: hosts.nextCursor });
  const hostnameKeys = new Set([...hosts.groups, ...next.groups].map(group => group.key));
  assert.equal(hostnameKeys.size, 34);
  assert.ok(hostnameKeys.has('spot-pa.googleapis.com'));
  await assert.rejects(logs.getGroups('dns', { ...query, grouping: 'domain', cursor: hosts.nextCursor }), /Invalid Gateway group cursor/);
  const network = await logs.getGroups('network', { grouping: 'domain', days: query.days, until: query.until });
  assert.equal(network.groups[0].key, '2001:db8::1');
  assert.equal(network.groups.find(group => group.key === 'googleapis.com')?.count, 1);
  const networkEvents = await logs.getEvents('network', undefined, query.days, query.until, { grouping: 'domain', group: '2001:db8::1' });
  assert.deepEqual(networkEvents.events.map(event => event.id), [networkId]);
  const http = await logs.getGroups('http', { grouping: 'domain', days: query.days, until: query.until });
  assert.deepEqual(http.groups.map(group => group.key), ['googleapis.com']);
  await assert.rejects(logs.getAnalytics('dns', query.days, query.until, { actions: 'UnknownAction' }), /Choose valid Gateway actions/);
  await assert.rejects(logs.getEvents('dns', undefined, query.days, query.until, { email: 'invalid' }), /Enter a valid email/);
});

test('import history pages are account-scoped and distinguish live, interrupted, and unassigned runs', async t => {
  const { prisma } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const base = { job_name: 'cloudflare24HrLogs', started_at: firstCutoff, status: 'SUCCESS', accountId };
  await prisma.logImportHistory.createMany({ data: [
    ...Array.from({ length: 18 }, (_, index) => ({ ...base, id: `local-${String(index).padStart(2, '0')}` })),
    { ...base, id: 'active', status: 'STARTED', trigger: 'manual', leaseUntil: new Date(firstCutoff.getTime() + 120_000) },
    { ...base, id: 'interrupted', status: 'STARTED', leaseUntil: new Date(firstCutoff.getTime() - 1) },
    { ...base, id: 'other-account-run', accountId: 'b'.repeat(32) },
    { ...base, id: 'unknown-account-run', accountId: null },
  ] });
  const logs = new LogsService(new CloudflareService(prisma), prisma);
  const first = await logs.getImportHistory();
  assert.equal(first.runs.length, 15);
  assert.ok(first.nextCursor);
  const second = await logs.getImportHistory(first.nextCursor);
  assert.equal(second.nextCursor, null);
  const runs = [...first.runs, ...second.runs];
  assert.equal(new Set(runs.map(run => run.id)).size, 20);
  assert.equal(runs.find(run => run.id === 'active')?.status, 'running');
  assert.equal(runs.find(run => run.id === 'interrupted')?.status, 'interrupted');
  await assert.rejects(logs.getImportHistory('other-account-run'), /Invalid import history cursor/);
  t.mock.timers.tick(120_001);
  const restarted = new LogsService(new CloudflareService(prisma), prisma);
  assert.equal((await restarted.getImportHistory(second.runs[0].id)).runs.find(run => run.id === 'active')?.status, 'interrupted');
});

test('HTTP CSV uses IST, redacts URLs, resolves labels, and neutralizes spreadsheet formulas', async t => {
  const { prisma } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  await saveHttpPage(prisma, [{
    ...await exampleLog(prisma, 'http', 'http-export'), datetime: firstEnd - 60,
    url: 'https://example.test/a/path?key=secret#private', http_host: 'example.test',
    email: ' +1+2', rule_id: 'policy-1', device_id: 'device-1', http_method_name: 'GET',
  } as unknown as CloudflareHTTPLog], accountId);
  const [event] = await readGatewayExportEvents(prisma, accountId, 'http', {}, 1);
  const csv = gatewayEventsCsv([event], ['time', 'url', 'email', 'policy', 'device', 'method'], {
    policies: [{ id: 'policy-1', name: '@policy' }], devices: [{ id: 'device-1', name: 'Émile, "Laptop"' }],
  }).toString();
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /IST","https:\/\/example\.test\/a\/path","'\+1\+2","'@policy","Émile, ""Laptop""","GET"/);
  assert.doesNotMatch(csv, /secret|private/);
});

test('policy and device labels include Cloudflare global policies and are cached per account', async t => {
  const { prisma } = await fixture(t);
  const cloudflare = new CloudflareService(prisma);
  const policyId = 'aabbccdd-1234-5678-9abc-abcdef012345';
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  let requested = 0;
  axios.defaults.adapter = async config => {
    requested += 1;
    const url = config.url ?? '';
    const scope = url.includes('/accounts/' + accountId + '/') ? accountId : 'b'.repeat(32);
    const cursor = (config.params as { cursor?: string })?.cursor;
    const isRule = url.endsWith('/gateway/rules');
    return { config, status: 200, statusText: 'OK', headers: {}, data: {
      success: true,
      result: isRule ? [{ id: policyId.toUpperCase().replaceAll('-', ''), name: scope.slice(0, 1) + ' rule' }] : cursor ? [{ id: 'device-2', name: 'Device Two' }] :
        [{ id: 'DEVICE-1', name: 'Device One' }],
      result_info: isRule || cursor ? {} : { cursor: 'second-page' },
    } };
  };
  const logs = new LogsService(cloudflare, prisma);
  const labels = await logs.getLabels();
  assert.deepEqual(labels.policies.filter(policy => !policy.global), [{ id: policyId, name: 'a rule' }]);
  assert.deepEqual(labels.policies.find(policy => policy.id === '00000001-a424-43fb-b1f1-d3eb35ed7ddd'),
    { id: '00000001-a424-43fb-b1f1-d3eb35ed7ddd', name: 'Bypass CF API', global: true });
  assert.deepEqual(labels.devices, [{ id: 'device-1', name: 'Device One' }, { id: 'device-2', name: 'Device Two' }]);
  assert.deepEqual(await logs.getLabels(), labels);
  assert.equal(requested, 3);
  await prisma.configuration.updateMany({ where: { name: 'cf_account_id' }, data: { value: 'b'.repeat(32) } });
  assert.deepEqual((await logs.getLabels()).policies.filter(policy => !policy.global), [{ id: policyId, name: 'b rule' }]);
  assert.equal(requested, 6);
});

test('Gateway log drill-downs use exact device, policy, and target filters across events, rankings, and export', async t => {
  const { prisma } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const policyId = 'dbeaf129-c546-4fab-b0f1-2e2c3555e9f7';
  const compactPolicyId = policyId.replaceAll('-', '');
  const dns = {
    ...await exampleLog(prisma, 'dns', 'dns-source'), datetime: firstEnd - 60, decision: 'blockedRule', email: ' Operator@Example.test ',
    query: 'Exact.Example.test.', device_id: ' FIXTURE-DEVICE ', policy_uuid: compactPolicyId.toUpperCase(),
  } as unknown as CloudflareDNSLog;
  const matches = Array.from({ length: 65 }, (_, index) => ({
    ...dns, query_id: `match-${index}`, policy_uuid: index % 2 ? policyId : dns.policy_uuid,
  }));
  await saveDnsPage(prisma, [
    ...matches,
    { ...dns, query_id: 'allow', decision: 'allow' },
    { ...dns, query_id: 'other-policy', policy_uuid: 'other' },
    { ...dns, query_id: 'other-device', device_id: 'fixture-device-2' },
    { ...dns, query_id: 'other-target', query: 'sub.exact.example.test' },
    { ...dns, query_id: 'bypass', decision: 'Bypass' },
  ], accountId);
  await saveDnsPage(prisma, [{ ...dns, query_id: 'other-account' }], 'b'.repeat(32));
  const ruleId = '00000001-a424-43fb-b1f1-d3eb35ed7ddd';
  await saveNetworkPage(prisma, [{
    ...await exampleLog(prisma, 'l4', 'network-bypass'), datetime: firstEnd - 60,
    sni: '', destination_ip: '2001:db8::1', action_name: 'Bypass', rule_id: ruleId.replaceAll('-', ''), device_id: 'fixture-device',
  } as unknown as CloudflareNetworkLog], accountId);
  await saveHttpPage(prisma, [{
    ...await exampleLog(prisma, 'http', 'http-block'), datetime: firstEnd - 60,
    http_host: 'Exact.Example.test.', action_name: 'block', rule_id: policyId, device_id: 'fixture-device',
  } as unknown as CloudflareHTTPLog], accountId);
  const cloudflare = new CloudflareService(prisma);
  t.mock.method(cloudflare, 'createGatewayLogLabelReader', async () => ({
    rules: async () => ({ success: true, result: [{ id: policyId, name: 'Office DNS blocking' }] }),
    devices: async () => ({ success: true, result: [] }),
  }));
  const logs = new LogsService(cloudflare, prisma);
  const range = { days: '1', until: String(firstCutoff.getTime()) };
  const query = { ...range, actions: 'Block', email: 'OPERATOR@example.test', deviceId: 'FIXTURE-DEVICE', policyId,
    target: 'exact.example.test' };
  const page = await logs.getEvents('dns', undefined, query.days, query.until, query);
  assert.equal(page.events.length, 50);
  assert.ok(page.nextCursor);
  const next = await logs.getEvents('dns', page.nextCursor, query.days, query.until, { ...query, policyId: compactPolicyId });
  assert.equal(next.events.length, 15);
  assert.equal(new Set([...page.events, ...next.events].map(event => event.id)).size, 65);
  const totals = await logs.getTotals(query);
  assert.deepEqual(totals.categories[0], { category: 'dns', total: 65, blocked: 65 });
  const groups = await logs.getGroups('dns', { ...query, grouping: 'hostname' });
  assert.deepEqual(groups.groups.map(group => [group.key, group.count]), [['exact.example.test', 65]]);
  const rankings = await logs.getAnalytics('dns', query.days, query.until, query);
  assert.deepEqual(rankings.rankings.find(item => item.kind === 'policy')?.entries, [{ value: policyId, count: 65 }]);
  const csv = await logs.exportEvents('dns', { ...query, columns: 'policy,action,query' });
  assert.equal(csv.data.toString().trim().split('\r\n').length, 66);
  assert.equal(csv.data.toString().match(/Office DNS blocking/g)?.length, 65);
  const bypasses = await logs.getEvents('dns', undefined, query.days, query.until, { ...range, actions: 'Bypass' });
  assert.deepEqual(bypasses.events.map(event => event.decision), ['Bypass']);
  assert.deepEqual((await logs.getTotals({ ...query, actions: 'Bypass,Block' })).categories[0], { category: 'dns', total: 66, blocked: 65 });
  const network = await logs.getEvents('network', undefined, query.days, query.until, { ...range, policyId: ruleId, target: '2001:db8::1' });
  assert.equal(network.events[0]?.decision, 'Bypass');
  const networkCsv = await logs.exportEvents('network', { ...range, policyId: ruleId, columns: 'policyName,action' });
  assert.match(networkCsv.data.toString(), /Bypass CF API/);
  const http = await logs.getEvents('http', undefined, query.days, query.until, { ...range, policyId, target: 'exact.example.test' });
  assert.equal(http.events[0]?.decision, 'Block');
  await assert.rejects(logs.getEvents('dns', undefined, query.days, query.until, { policyId: 'a/b' }), /valid Gateway policy/);
});

test('insights use retained account-scoped checkpoint windows and count allowed distinct HTTP hosts by user', async t => {
  const { prisma } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const start = firstEnd - daySeconds;
  const httpEnd = firstEnd - 3600;
  const dns = { ...await exampleLog(prisma, 'dns', 'dns'), datetime: start, query: 'EXAMPLE.test.', blocked: true } as unknown as CloudflareDNSLog;
  const http = {
    ...await exampleLog(prisma, 'http', 'base-http'), datetime: httpEnd - 1,
    email: ' Admin@Example.test ', http_host: 'Example.Test.:443', action_name: 'allow',
  } as unknown as CloudflareHTTPLog;
  const logs = new LogsService(new CloudflareService(prisma), prisma);
  assert.deepEqual(await logs.getInsights(), { dns: null, http: null });
  await saveGatewayLogCheckpoint(prisma, accountId, 'dns', firstCutoff, firstCutoff);
  const httpWindowEnd = new Date(httpEnd * 1000);
  await saveGatewayLogCheckpoint(prisma, accountId, 'http', httpWindowEnd, firstCutoff);
  assert.equal((await logs.getInsights()).dns?.blockedQueries, 0);
  await saveDnsPage(prisma, [
    dns,
    { ...dns, query_id: 'dns-2', query: 'example.test', blocked: false },
    { ...dns, query_id: 'dns-3', query: 'another.test' },
    { ...dns, query_id: 'dns-4', datetime: start - 1 },
    { ...dns, query_id: 'dns-5', datetime: firstEnd },
  ], accountId);
  await saveDnsPage(prisma, [{ ...dns, query_id: 'other-account-dns' }], 'b'.repeat(32));
  await saveHttpPage(prisma, [
    http,
    { ...http, request_id: 'same-host', http_host: 'example.test:8443' },
    { ...http, request_id: 'different-host', http_host: 'another.test' },
    { ...http, request_id: 'ipv6', http_host: '[2001:db8::5]:80' },
    { ...http, request_id: 'ipv6-other-port', http_host: '[2001:db8::5]:443' },
    { ...http, request_id: 'blocked-host', http_host: 'blocked.test', action_name: 'block' },
    { ...http, request_id: 'malformed-host', http_host: 'https://private.test/secret' },
    { ...http, request_id: 'empty-user', email: '', http_host: 'guest.test' },
    { ...http, request_id: 'after-window', datetime: httpEnd, http_host: 'outside.test' },
    ...Array.from({ length: 11 }, (_, index) => ({ ...http, request_id: `other-${index}`, email: `user-${index}@example.test` })),
  ], accountId);
  await saveHttpPage(prisma, [{ ...http, request_id: 'other-account-host', http_host: 'other-account.test' }], 'b'.repeat(32));

  const overview = await logs.getInsights();
  assert.deepEqual(overview.dns, {
    from: new Date(start * 1000).toISOString(), to: firstCutoff.toISOString(), blockedQueries: 2,
    topNames: [{ name: 'example.test', queries: 2 }, { name: 'another.test', queries: 1 }],
  });
  assert.equal(overview.http?.to, httpWindowEnd.toISOString());
  assert.deepEqual(overview.http?.users[0], { email: 'admin@example.test', uniqueHosts: 3 });
  assert.equal(overview.http?.users.length, 10);
  assert.ok(overview.http?.nextCursor);
  const next = await logs.getInsights(overview.http.nextCursor);
  assert.equal(next.http?.users.length, 2);
  assert.equal(next.http?.nextCursor, null);
  assert.equal(new Set([...overview.http.users, ...next.http.users].map(user => user.email)).size, 12);
});

const fakeBotToken = '123456789:fixture_only_bot_token_never_sent';
const weeklyDue = new Date('2026-12-07T12:30:00.000Z');

test('Telegram encrypts the token and sends tests with the draft without modifying saved settings', async t => {
  const { prisma } = await fixture(t);
  const telegram = new TelegramService(prisma);
  assert.deepEqual(await telegram.settings(), { chatId: '', tokenConfigured: false });
  await assert.rejects(telegram.save({ chatId: 'invalid', token: fakeBotToken }), /numeric Telegram chat ID/);
  await assert.rejects(telegram.save({ chatId: '-100123', token: 'invalid' }), /valid Telegram bot token/);
  assert.deepEqual(await telegram.save({ chatId: '-100123', token: fakeBotToken }), { chatId: '-100123', tokenConfigured: true });
  const row = await prisma.configuration.findFirstOrThrow({ where: { name: 'telegram_notifications' } });
  assert.ok(!row.value.includes(fakeBotToken));
  assert.equal(JSON.parse(row.value).chatId, '-100123');

  const requests: { url?: string; chat: string }[] = [];
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  let rejected = false;
  axios.defaults.adapter = async config => {
    const body = JSON.parse(config.data);
    requests.push({ url: config.url, chat: body.chat_id });
    return { config, status: rejected ? 403 : 200, statusText: '', headers: {}, data: rejected ?
      { ok: false, error_code: 403, description: 'Provider echo ' + fakeBotToken } :
      { ok: true, result: { message_id: 123 } } };
  };
  const draftToken = '456789123:another_fixture_only_token_value';
  await telegram.test({ chatId: '-100456', token: draftToken });
  assert.deepEqual(requests[0], { url: `https://api.telegram.org/bot${draftToken}/sendMessage`, chat: '-100456' });
  assert.deepEqual(await telegram.settings(), { chatId: '-100123', tokenConfigured: true });
  await telegram.test({ chatId: '@AnotherChannel' });
  assert.deepEqual(requests[1], { url: `https://api.telegram.org/bot${fakeBotToken}/sendMessage`, chat: '@anotherchannel' });
  rejected = true;
  await assert.rejects(telegram.test({ chatId: '-100456' }), (error: Error) =>
    /Telegram blocked the send/.test(error.message) && !error.message.includes(fakeBotToken));
  await telegram.remove();
  await assert.rejects(telegram.test({ chatId: '-100456' }), /Enter a Telegram bot token/);
  assert.equal(requests.length, 3);
});

async function notificationFixture(t: TestContext) {
  const { prisma, initialize, openDatabase } = await fixture(t);
  await prisma.localAdmin.create({ data: { email: 'admin@example.test', name: 'Fixture Admin' } });
  const create = (db: PrismaService) => {
    const cloudflare = new CloudflareService(db);
    const setup = new SetupService(db, cloudflare);
    t.mock.method(setup, 'isSetupComplete', async () => true);
    const smtp = new SmtpService(setup);
    const configured = t.mock.method(smtp, 'configured', async () => true);
    const sendEmail = t.mock.method(smtp, 'sendNotification', async () => {});
    const telegram = new TelegramService(db);
    const sendTelegram = t.mock.method(telegram, 'sendNotification', async () => {});
    const delivery = new GatewayNotificationService(db, cloudflare, setup, smtp, telegram);
    return { cloudflare, configured, setup, smtp, telegram, sendEmail, sendTelegram, delivery };
  };
  return { prisma, initialize, openDatabase, create, ...create(prisma) };
}

test('service alerts are opt-in, debounce failures and recoveries, and persist across restarts', async t => {
  const { prisma, cloudflare, setup, delivery, telegram, sendEmail, sendTelegram, openDatabase, create } = await notificationFixture(t);
  const monitor = new ServiceMonitorService(prisma, cloudflare, setup, delivery);
  await telegram.save({ chatId: '-100123', token: fakeBotToken });
  let originStatus = 503;
  const probes: string[] = [];
  const server = createServer((request, response) => {
    probes.push(request.method + ' ' + request.url);
    response.writeHead(originStatus, { Location: '/redirected' });
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}/health`;
  await prisma.application.createMany({ data: [
    { id: 'origin', name: 'Test origin', logoUrl: 'https://assets.example.test/app.png', destinationType: 'URI', destinationUrl: origin, exposureType: 'PUBLIC', publicUrl: 'https://example.test' },
    { id: 'local', name: 'Local only', destinationType: 'URI', destinationUrl: origin + '/local', exposureType: 'LOCAL' },
  ] });
  let tunnelStatus = 'down';
  const inventory = async () => {
    if (tunnelStatus === 'unavailable') throw new Error('Temporary Cloudflare failure');
    return [{ id: 'tunnel', name: 'Test tunnel', deleted_at: null, status: tunnelStatus }] as CloudflareTunnel[];
  };
  t.mock.method(cloudflare, 'getTunnelsForMonitoring', inventory);
  const at = (index: number) => new Date(firstCutoff.getTime() + index * 5 * 60_000);
  const count = () => prisma.notification.count();
  await monitor.check(at(0));
  assert.equal(probes.length, 0);
  assert.equal(await count(), 0);
  assert.deepEqual(await monitor.settings(), { applicationOrigins: false, cloudflareTunnels: false });
  await monitor.save({ applicationOrigins: true, cloudflareTunnels: true });
  await monitor.check(at(1));
  await monitor.check(at(1));
  await monitor.check(at(2));
  assert.equal(await count(), 0);

  const db = openDatabase();
  try {
    const restarted = create(db);
    t.mock.method(restarted.cloudflare, 'getTunnelsForMonitoring', inventory);
    const afterRestart = new ServiceMonitorService(db, restarted.cloudflare, restarted.setup, restarted.delivery);
    await afterRestart.check(at(3));
    await afterRestart.check(at(4));
    assert.equal(await count(), 2);
    assert.equal(await prisma.gatewayNotificationDelivery.count(), 4);
    const outage = await prisma.gatewayNotificationDelivery.findFirstOrThrow({ where: { channel: 'email', subject: 'Application origin down' } });
    assert.match(outage.emailDetails!, /"logoUrl":"https:\/\/assets.example.test\/app.png"/);
    assert.equal(await prisma.gatewayNotificationDelivery.count({ where: { channel: 'telegram', emailDetails: { not: null } } }), 0);
    await delivery.drain();
    assert.equal(sendEmail.mock.callCount(), 2);
    assert.equal(sendTelegram.mock.callCount(), 2);
    assert.equal(await prisma.gatewayNotificationDelivery.count({ where: { emailDetails: { not: null } } }), 0);

    originStatus = 401;
    tunnelStatus = 'healthy';
    await afterRestart.check(at(5));
    tunnelStatus = 'unavailable';
    await afterRestart.check(at(6));
    assert.equal(await count(), 3);
    originStatus = 302;
    tunnelStatus = 'healthy';
    await afterRestart.check(at(7));
    assert.equal(await count(), 3);
    await afterRestart.check(at(8));
    assert.equal(await count(), 4);
    assert.ok(probes.every(probe => probe === 'HEAD /health'));
    assert.equal(await prisma.gatewayNotificationDelivery.count(), 8);
    await monitor.save({ applicationOrigins: false, cloudflareTunnels: false });
    assert.equal(await prisma.serviceMonitorState.count(), 0);
  } finally {
    await db.$disconnect();
  }
});

test('service monitoring excludes unsupported origins, embedded credentials, and literal metadata targets', () => {
  for (const url of ['tcp://localhost:8000', 'http://user:secret@example.test', 'http://169.254.169.254',
    'http://[::ffff:169.254.169.254]', 'http://[fd00:ec2::254]', 'http://[fe80::1]']) {
    assert.equal(monitoredOrigin(url), null);
  }
  assert.equal(monitoredOrigin('https://192.168.1.2:8080/')?.port, '8080');
  assert.equal(monitoredOrigin('http://[::1]:3000/')?.hostname, '[::1]');
});

test('the Gateway import email uses the actual event range across categories and pages, including duplicates', async t => {
  const { prisma, cloudflare, delivery, sendEmail } = await notificationFixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  const first = { ...await exampleLog(prisma, 'dns', 'first'), datetime: firstEnd - daySeconds + 60 };
  const dns = { ...await exampleLog(prisma, 'dns', 'dns'), datetime: firstEnd - 120 };
  const network = { ...await exampleLog(prisma, 'l4', 'network'), datetime: firstEnd - 3_000 };
  const http = { ...await exampleLog(prisma, 'http', 'http'), datetime: firstEnd - 240 };
  const last = { ...await exampleLog(prisma, 'http', 'last'), datetime: firstEnd - 60 };
  await saveDnsPage(prisma, [first as unknown as CloudflareDNSLog], accountId);
  mockLogPages(t, (category, page) => {
    if (category === 'dns' && page === 1) return logPage([dns, first]);
    if (category === 'l4' && page === 1) return logPage([network]);
    if (category === 'http' && page === 1) return logPage([http]);
    if (category === 'http' && page === 2) {
      t.mock.timers.tick(42_000);
      return logPage([last]);
    }
    return logPage();
  });
  const cron = new CronService(new ConfigService(), cloudflare, prisma, new NotificationsService(prisma), delivery);
  assert.equal((await cron.runCloudflare24HrLogs(firstCutoff, false)).status, 'success');
  await delivery.drain();
  assert.equal(sendEmail.mock.callCount(), 1);
  const [, , body, json] = sendEmail.mock.calls[0].arguments;
  assert.match(body, /Manual import\nLogs fetched\n5 Dec 2026,? 16:37:00 IST to 6 Dec 2026,? 16:35:00 IST/);
  assert.match(body, /Import duration · 42 seconds/);
  assert.doesNotMatch(body, /Started |Finished /);
  const details = JSON.parse(json!);
  assert.deepEqual(details.eventRange, { from: '2026-12-05T11:07:00.000Z', to: '2026-12-06T11:05:00.000Z' });
  assert.deepEqual(details.counts, { dns: 1, network: 1, http: 2, duplicates: 1 });
});

test('Gateway imports queue one outcome per configured channel and history reports transport failure independently', async t => {
  const { prisma, cloudflare, delivery, telegram, initialize, openDatabase, create } = await notificationFixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  await telegram.save({ chatId: '-100123', token: fakeBotToken });
  const cron = new CronService(new ConfigService(), cloudflare, prisma, new NotificationsService(prisma), delivery);
  let failDns = false;
  const partial = { ...await exampleLog(prisma, 'dns', 'partial'), datetime: firstEnd + 60 };
  mockLogPages(t, (category, page) => {
    if (!failDns || category !== 'dns') return logPage();
    return page === 1 ? logPage([partial]) : { success: false };
  });

  await cron.runCloudflare24HrLogs(firstCutoff, false);
  t.mock.timers.tick(dayMs);
  failDns = true;
  await cron.runCloudflare24HrLogs(new Date());
  const original = new LogsService(cloudflare, prisma);
  const queued = (await original.getImportHistory()).runs;
  assert.deepEqual(queued.map(run => [run.trigger, run.status, run.deliveries.map(entry => entry.status)]), [
    ['scheduled', 'failed', ['PENDING', 'PENDING']], ['manual', 'success', ['PENDING', 'PENDING']],
  ]);
  await delivery.completeImport({ accountId, runId: queued[0].id, trigger: 'scheduled',
    startedAt: new Date(queued[0].startedAt), completed_at: new Date(queued[0].finishedAt!),
    status: 'FAILED', message: queued[0].message! });
  assert.equal(await prisma.gatewayNotificationDelivery.count(), 4);

  initialize();
  const restarted = openDatabase();
  try {
    const worker = create(restarted);
    worker.sendEmail.mock.mockImplementation(async (_recipient, subject) => {
      if (subject.endsWith('failed')) throw new SmtpDeliveryError('The SMTP server rejected authentication.');
    });
    await worker.delivery.drain();
    await worker.delivery.drain();
    assert.equal(worker.sendEmail.mock.callCount(), 2);
    assert.equal(worker.sendTelegram.mock.callCount(), 2);
    assert.ok(worker.sendEmail.mock.calls.every(call => call.arguments[0] === 'admin@example.test'));
    const failedEmail = worker.sendEmail.mock.calls.find(call => call.arguments[1].endsWith('failed'))!;
    assert.match(failedEmail.arguments[2], /Logs fetched\n6 Dec 2026,? 16:37:00 IST to 6 Dec 2026,? 16:37:00 IST/);
    assert.match(failedEmail.arguments[2], /retry on the next scheduled run/);
    const emptyEmail = worker.sendEmail.mock.calls.find(call => call.arguments[1].endsWith('completed'))!;
    assert.match(emptyEmail.arguments[2], /No log events returned/);
    assert.ok(worker.sendTelegram.mock.calls.some(call => call.arguments[0] === '-100123'
      && /Started .*\nFinished .*\n[\s\S]+retry on the next scheduled run/.test(call.arguments[2])));
    assert.equal(await restarted.gatewayNotificationDelivery.count({ where: { body: { not: null } } }), 0);
    const timelines = (await new LogsService(worker.cloudflare, restarted).getImportHistory()).runs;
    assert.deepEqual(timelines.map(run => [run.status, run.deliveries.map(entry => entry.status)]),
      [['failed', ['FAILED', 'SENT']], ['success', ['SENT', 'SENT']]]);
    assert.match(timelines[0].deliveries[0].failure ?? '', /authentication/);
  } finally {
    await restarted.$disconnect();
  }
});

test('the notification worker cancels changed destinations and never automatically resends unconfirmed deliveries', async t => {
  const { prisma, delivery, telegram, sendEmail, sendTelegram, configured } = await notificationFixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: firstCutoff });
  await telegram.save({ chatId: '-100123', token: fakeBotToken });
  await prisma.logImportHistory.create({ data: { id: 'job', job_name: 'cloudflare24HrLogs', started_at: firstCutoff, status: 'STARTED', accountId } });
  await delivery.completeImport({ accountId, runId: 'job', trigger: 'manual', startedAt: firstCutoff,
    completed_at: firstCutoff, status: 'SUCCESS', message: 'Finished.' });
  await telegram.save({ chatId: '-100456' });
  await prisma.gatewayNotificationDelivery.updateMany({ where: { channel: 'email' },
    data: { status: 'SENDING', updatedAt: new Date(firstCutoff.getTime() - 6 * 60_000) } });
  await delivery.drain();
  await delivery.drain();
  assert.equal(sendEmail.mock.callCount(), 0);
  assert.equal(sendTelegram.mock.callCount(), 0);
  assert.deepEqual((await prisma.gatewayNotificationDelivery.findMany({ orderBy: { channel: 'asc' } })).map(row => [row.status, row.body]),
    [['UNCERTAIN', null], ['CANCELLED', null]]);

  await telegram.remove();
  configured.mock.mockImplementation(async () => false);
  await prisma.logImportHistory.create({ data: { id: 'no-channels', job_name: 'cloudflare24HrLogs', started_at: firstCutoff, status: 'STARTED', accountId } });
  await delivery.completeImport({ accountId, runId: 'no-channels', trigger: 'scheduled', startedAt: firstCutoff,
    completed_at: firstCutoff, status: 'SUCCESS', message: 'Finished.' });
  assert.equal(await prisma.gatewayNotificationDelivery.count(), 2);
  assert.equal((await prisma.logImportHistory.findUnique({ where: { id: 'no-channels' } }))?.status, 'SUCCESS');
});

test('weekly insights cover the previous IST week, disclose gaps, and enqueue once per channel', async t => {
  const { prisma, delivery, telegram, sendEmail, sendTelegram } = await notificationFixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: weeklyDue });
  await telegram.save({ chatId: '-100123', token: fakeBotToken });
  const dns = { ...await exampleLog(prisma, 'dns', 'week-dns'), datetime: firstEnd, query: 'example.test', decision: 'blockedRule', email: 'user@example.test' } as unknown as CloudflareDNSLog;
  const network = { ...await exampleLog(prisma, 'l4', 'week-net'), datetime: firstEnd, sni: 'network.example.test', action_name: 'allow' } as unknown as CloudflareNetworkLog;
  const http = { ...await exampleLog(prisma, 'http', 'week-http'), datetime: firstEnd, http_host: 'http.example.test', action_name: 'allow', url: 'https://http.example.test/?key=private' } as unknown as CloudflareHTTPLog;
  const until = Date.parse('2026-12-06T18:30:00.000Z');
  await saveDnsPage(prisma, [dns, { ...dns, query_id: 'following-week', datetime: until / 1000 }], accountId);
  await saveDnsPage(prisma, [{ ...dns, query_id: 'other-account-dns' }], 'b'.repeat(32));
  await saveNetworkPage(prisma, [network], accountId);
  await saveHttpPage(prisma, [http], accountId);
  const start = until - 7 * dayMs;
  await prisma.gatewayLogImportWindow.createMany({ data: Array.from({ length: 7 }, (_, index) => ({
    accountId, category: 'dns', status: 'SUCCESS', attempts: 1, runId: 'coverage', cycleAt: weeklyDue,
    windowStart: new Date(start + index * dayMs), windowEnd: new Date(start + (index + 1) * dayMs),
  })) });
  await delivery.weekly(weeklyDue);
  await delivery.weekly(weeklyDue);
  const entries = await prisma.gatewayNotificationDelivery.findMany();
  assert.equal(entries.length, 2);
  const email = entries.find(entry => entry.channel === 'email');
  assert.match(email?.emailDetails ?? '', /"kind":"weekly"/);
  assert.doesNotMatch(email?.emailDetails ?? '', /key=private|user@example\.test/);
  const body = entries[0].body ?? '';
  assert.match(body, /30 Nov 2026, 00:00 IST through 7 Dec 2026, 00:00 IST/);
  assert.match(body, /DNS queries: 1 total, 1 blocked\.\nTop destinations: example\.test \(1\)/);
  assert.match(body, /Network sessions: 1 total, 0 blocked\.\nIncomplete import coverage \(0 of 7 days/);
  assert.match(body, /HTTP requests: 1 total, 0 blocked/);
  assert.doesNotMatch(body, /key=private|user@example\.test/);
  await delivery.drain();
  assert.equal(sendEmail.mock.callCount(), 1);
  assert.equal(sendTelegram.mock.callCount(), 1);
  await delivery.weekly(weeklyDue);
  await delivery.drain();
  assert.equal(sendTelegram.mock.callCount(), 1);
});

test('weekly insights are scheduled on Monday at 18:00 IST', async t => {
  const { prisma, cloudflare, delivery } = await notificationFixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(weeklyDue.getTime() - 500) });
  const weekly = t.mock.method(delivery, 'weekly', async () => {});
  const cron = new CronService(new ConfigService(), cloudflare, prisma, new NotificationsService(prisma), delivery);
  t.after(() => cron.onModuleDestroy());
  await cron.onModuleInit();
  t.mock.timers.tick(499);
  assert.equal(weekly.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.deepEqual(weekly.mock.calls.map(call => call.arguments), [[weeklyDue]]);
});
