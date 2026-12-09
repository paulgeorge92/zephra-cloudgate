import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import os from 'node:os';
import { test } from 'node:test';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { PrismaService } from '../prisma.service';
import { SYSTEM_STATS_INTERVAL_MS } from '../shared/types';
import { DashboardService } from './dashboard.service';
import { sampleNetworkCounters, type NetworkCounterWindow } from './windows-network-sampler';

test('Windows system stats use measured rates while a single adapter lookup is pending', async (t) => {
  const dashboard = new DashboardService({} as PrismaService, {} as CloudflareService);
  let time = 10_000;
  t.mock.method(performance, 'now', () => time);
  t.mock.method(os, 'platform', () => 'win32' as const);
  t.mock.method(os, 'networkInterfaces', () => ({
    Ethernet: [{
      address: '192.0.2.10', family: 'IPv4', netmask: '255.255.255.0', mac: '', internal: false, cidr: null,
    }],
    WiFi: [
      { address: '192.0.2.20', family: 'IPv4', netmask: '255.255.255.0', mac: '', internal: false, cidr: null },
      { address: 'fe80::1', family: 'IPv6', netmask: 'ffff:ffff:ffff:ffff::', mac: '', internal: false, cidr: null, scopeid: 12 },
      { address: '2001:db8::1', family: 'IPv6', netmask: 'ffff:ffff:ffff:ffff::', mac: '', internal: false, cidr: null, scopeid: 0 },
    ],
  }));

  let finishLookup!: (error: Error | null, stdout?: string) => void;
  const lookup = t.mock.method(childProcess, 'execFile', ((
    _file: string, _args: string[], _options: object, callback: typeof finishLookup,
  ) => {
    finishLookup = callback;
    return {} as childProcess.ChildProcess;
  }) as typeof childProcess.execFile);

  const baseline = sampleNetworkCounters(100, 50, null);
  time += SYSTEM_STATS_INTERVAL_MS;
  const measured = sampleNetworkCounters(1100, 550, baseline.current);
  t.mock.method(dashboard, 'getNetworkSnapshot', async () => measured);

  const first = await dashboard.getSystemStats();
  assert.equal(first.network.interfaceName, 'Network');
  assert.equal(first.network.sampledAt, measured.current.sampledAt);
  assert.ok(first.network.downloadBps && first.network.downloadBps > 0);
  assert.ok(first.cpu.cores > 0 && first.memory.total > 0);

  time += 7_000;
  assert.deepEqual((await dashboard.getSystemStats()).network, first.network);
  assert.equal(lookup.mock.callCount(), 1);
  assert.deepEqual(lookup.mock.calls[0].arguments.slice(0, 3), ['netstat.exe', ['-r'], {
    windowsHide: true, timeout: 12_000,
  }]);
  finishLookup(null, [
    '0.0.0.0 0.0.0.0 192.0.2.1 192.0.2.20 25',
    '0.0.0.0 0.0.0.0 192.0.2.1 192.0.2.10 50',
    '0.0.0.0 0.0.0.0 192.0.2.1 1',
  ].join('\r\n'));
  await new Promise(resolve => setImmediate(resolve));

  time += SYSTEM_STATS_INTERVAL_MS;
  const refreshed = await dashboard.getSystemStats();
  assert.equal(refreshed.network.interfaceName, 'WiFi');
  assert.deepEqual(refreshed.network.interfaceAddress, { ipv4: '192.0.2.20', ipv6: '2001:db8::1' });
  assert.equal(refreshed.network.downloadBps, first.network.downloadBps);

  time += 30_000;
  assert.equal((await dashboard.getSystemStats()).network.interfaceName, 'WiFi');
  assert.equal(lookup.mock.callCount(), 2);
  finishLookup(new Error('Simulated route lookup timeout'));
  await new Promise(resolve => setImmediate(resolve));
  time += SYSTEM_STATS_INTERVAL_MS;
  assert.equal((await dashboard.getSystemStats()).network.interfaceName, 'WiFi');
  assert.equal(lookup.mock.callCount(), 2);
});

test('shares an in-flight system sample and refreshes it after one sampling interval', async (t) => {
  const dashboard = new DashboardService({} as PrismaService, {} as CloudflareService);
  let time = 10_000;
  t.mock.method(performance, 'now', () => time);
  t.mock.method(dashboard, 'getNetworkInterfaceName', async () => ({
    name: 'Ethernet',
    address: { ipv4: '192.0.2.1', ipv6: null },
  }));
  let resolveCounters!: (counters: NetworkCounterWindow) => void;
  const readCounters = t.mock.method(dashboard, 'getNetworkSnapshot', () => new Promise<NetworkCounterWindow>(resolve => {
    resolveCounters = resolve;
  }));

  const pending = dashboard.getSystemStats();
  const overlapping = dashboard.getSystemStats();
  await Promise.resolve();
  assert.equal(readCounters.mock.callCount(), 1);
  const counters = sampleNetworkCounters(1200, 300, null);
  resolveCounters(counters);
  const first = await pending;
  assert.equal(await overlapping, first);
  assert.equal(first.network.downloadBps, null);
  assert.equal(first.network.uploadBps, null);
  assert.equal(first.network.download, '—');
  assert.equal(first.network.upload, '—');

  time += SYSTEM_STATS_INTERVAL_MS - 1;
  assert.equal(await dashboard.getSystemStats(), first);
  assert.equal(readCounters.mock.callCount(), 1);

  time += 1;
  const refresh = dashboard.getSystemStats();
  await Promise.resolve();
  assert.equal(readCounters.mock.callCount(), 2);
  const intervalSeconds = SYSTEM_STATS_INTERVAL_MS / 1000;
  const nextCounters = sampleNetworkCounters(1200 + 1000 * intervalSeconds, 300 + 500 * intervalSeconds, counters.current);
  resolveCounters(nextCounters);
  const next = await refresh;
  assert.notEqual(next, first);
  assert.equal(next.network.downloadBps, 1000);
  assert.equal(next.network.uploadBps, 500);
  assert.equal(next.network.sampledAt, nextCounters.current.sampledAt);
});

test('distinguishes unavailable network counters from a measured zero rate', async (t) => {
  const dashboard = new DashboardService({} as PrismaService, {} as CloudflareService);
  let time = 10_000;
  t.mock.method(performance, 'now', () => time);
  t.mock.method(dashboard, 'getNetworkInterfaceName', async () => ({
    name: 'Ethernet',
    address: { ipv4: '192.0.2.1', ipv6: null },
  }));
  const baseline = sampleNetworkCounters(1200, 300, null);
  const readCounters = t.mock.method(dashboard, 'getNetworkSnapshot', async () => null as NetworkCounterWindow | null);

  const { network: unavailable } = await dashboard.getSystemStats();
  assert.equal(unavailable.sampledAt, null);
  assert.equal(unavailable.downloadBps, null);
  assert.equal(unavailable.uploadBps, null);
  assert.equal(unavailable.download, '—');
  assert.equal(unavailable.upload, '—');

  time += SYSTEM_STATS_INTERVAL_MS;
  readCounters.mock.mockImplementationOnce(async () => sampleNetworkCounters(1200, 300, baseline.current));
  const { network: idle } = await dashboard.getSystemStats();
  assert.equal(idle.downloadBps, 0);
  assert.equal(idle.uploadBps, 0);
  assert.equal(idle.download, '0 B/s');
  assert.equal(idle.upload, '0 B/s');
});

test('a failed system sample releases the shared request so the next poll can retry', async (t) => {
  const dashboard = new DashboardService({} as PrismaService, {} as CloudflareService);
  t.mock.method(dashboard, 'getNetworkInterfaceName', async () => ({
    name: 'Ethernet',
    address: { ipv4: '192.0.2.1', ipv6: null },
  }));
  const readCounters = t.mock.method(dashboard, 'getNetworkSnapshot', async () => sampleNetworkCounters(1200, 300, null));
  readCounters.mock.mockImplementationOnce(async () => {
    throw new Error('Could not read counters');
  });

  await assert.rejects(dashboard.getSystemStats(), /Could not read counters/);
  const stats = await dashboard.getSystemStats();
  assert.equal(stats.network.interfaceName, 'Ethernet');
  assert.equal(readCounters.mock.callCount(), 2);
});
