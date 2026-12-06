import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareDNSLog, CloudflareHTTPLog, CloudflareNetworkLog } from '../cloudflare/cloudflare.types';
import { LogsService } from '../logs/logs.service';
import { gatewayLogRetentionCutoff, pruneGatewayLogs } from '../logs/gateway-log-retention';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma.service';
import { CronService } from './cron.service';
import { saveDnsPage, saveGatewayLogCheckpoint, saveHttpPage, saveNetworkPage } from './gateway-log-storage';
import { claimGatewayLogWindow, completeGatewayLogWindow, renewGatewayLogWindow } from './gateway-log-windows';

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
  const prisma = { $executeRaw: async () => 0, configuration: { findFirst: async () => null } };
  const remove = t.mock.method(prisma, '$executeRaw');
  const cron = new CronService(config, {} as CloudflareService, prisma as unknown as PrismaService, {} as NotificationsService);
  t.after(() => cron.onModuleDestroy());
  await cron.onModuleInit();
  t.mock.timers.tick(9);
  assert.equal(remove.mock.callCount(), 0);
  t.mock.timers.tick(1);
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  assert.equal(remove.mock.callCount(), 3);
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
    source_ip: 'secret-source', url: 'https://example.test/private', added_headers: ['secret-header'],
    uploaded_file_names: ['secret-file'], dlp_match_context: 'secret-dlp', gen_ai_prompt_request: 'secret-prompt',
  } as unknown as CloudflareHTTPLog;
  const network = {
    ...await exampleLog(prisma, 'l4', 'network'), datetime: time, sni: 'network.example.test',
    destination_ip: '192.0.2.42', destination_port: 443, source_ip: 'secret-source', transport: 'tcp', action_name: 'block',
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
  assert.ok(events.every(event => event.category === 'dns' && event.name === 'example.test' && event.decision === 'Blocked'));
  assert.equal(events[0].observedAt, new Date(time * 1000).toISOString());
  assert.doesNotMatch(JSON.stringify(events), /secret|legacy|other-account/);
  const [networkEvent] = (await logs.getEvents('network')).events;
  assert.deepEqual({ ...networkEvent, id: 'ignored' }, {
    id: 'ignored', category: 'network', observedAt: events[0].observedAt, email: null, decision: 'block',
    hostname: 'network.example.test', destinationIp: '192.0.2.42', destinationPort: 443, protocol: 'tcp',
  });
  const { events: httpEvents } = await logs.getEvents('http');
  assert.deepEqual(httpEvents.map(event => event.category === 'http' && event.hostname).sort(), ['example.test:444', null]);
  assert.doesNotMatch(JSON.stringify(httpEvents), /secret|private|source_ip|url|dlp/i);
  await assert.rejects(logs.getEvents('audit'), /Choose DNS, Network, or HTTP/);
  await assert.rejects(logs.getEvents('http', first.nextCursor), /Invalid Gateway event cursor/);
  await assert.rejects(logs.getEvents('dns', 'invalid'), /Invalid log cursor/);
  await prisma.configuration.updateMany({ where: { name: 'cf_account_id' }, data: { value: 'b'.repeat(32) } });
  assert.equal((await logs.getEvents('dns')).events.length, 1);
  assert.equal((await logs.getEvents('network')).events.length, 0);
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
