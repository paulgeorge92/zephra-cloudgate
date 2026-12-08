import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { PrismaService } from '../prisma.service';
import { SYSTEM_STATS_INTERVAL_MS } from '../shared/types';
import { DashboardService } from './dashboard.service';
import { sampleNetworkCounters, type NetworkCounterWindow } from './windows-network-sampler';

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
