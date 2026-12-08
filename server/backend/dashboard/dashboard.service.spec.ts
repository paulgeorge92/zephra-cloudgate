import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { PrismaService } from '../prisma.service';
import { SYSTEM_STATS_INTERVAL_MS } from '../shared/types';
import { DashboardService } from './dashboard.service';

test('shares an in-flight system sample and refreshes it after three seconds', async (t) => {
  const dashboard = new DashboardService({} as PrismaService, {} as CloudflareService);
  let time = 10_000;
  t.mock.method(performance, 'now', () => time);
  t.mock.method(dashboard, 'getNetworkInterfaceName', async () => ({
    name: 'Ethernet',
    address: { ipv4: '192.0.2.1', ipv6: null },
  }));
  let resolveCounters!: (counters: { currentRx: number; currentTx: number }) => void;
  const readCounters = t.mock.method(dashboard, 'getNetworkSnapshot', () => new Promise(resolve => {
    resolveCounters = resolve;
  }));

  const pending = dashboard.getSystemStats();
  const overlapping = dashboard.getSystemStats();
  await Promise.resolve();
  assert.equal(readCounters.mock.callCount(), 1);
  resolveCounters({ currentRx: 1200, currentTx: 300 });
  const first = await pending;
  assert.equal(await overlapping, first);

  time += SYSTEM_STATS_INTERVAL_MS - 1;
  assert.equal(await dashboard.getSystemStats(), first);
  assert.equal(readCounters.mock.callCount(), 1);

  time += 1;
  const refresh = dashboard.getSystemStats();
  await Promise.resolve();
  assert.equal(readCounters.mock.callCount(), 2);
  resolveCounters({ currentRx: 4200, currentTx: 1800 });
  const next = await refresh;
  assert.notEqual(next, first);
  assert.equal(next.network.downloadBps, 1000);
  assert.equal(next.network.uploadBps, 500);
});

test('a failed system sample releases the shared request so the next poll can retry', async (t) => {
  const dashboard = new DashboardService({} as PrismaService, {} as CloudflareService);
  t.mock.method(dashboard, 'getNetworkInterfaceName', async () => ({
    name: 'Ethernet',
    address: { ipv4: '192.0.2.1', ipv6: null },
  }));
  const readCounters = t.mock.method(dashboard, 'getNetworkSnapshot', async () => ({
    currentRx: 1200,
    currentTx: 300,
  }));
  readCounters.mock.mockImplementationOnce(async () => {
    throw new Error('Could not read counters');
  });

  await assert.rejects(dashboard.getSystemStats(), /Could not read counters/);
  const stats = await dashboard.getSystemStats();
  assert.equal(stats.network.interfaceName, 'Ethernet');
  assert.equal(readCounters.mock.callCount(), 2);
});
