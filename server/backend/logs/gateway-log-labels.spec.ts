import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { PrismaService } from '../prisma.service';
import { readGatewayLogLabels } from './gateway-log-labels';
import { LogsService } from './logs.service';

test('Gateway label lookup retains last known names when optional Cloudflare requests time out', async () => {
  const accountId = 'a'.repeat(32);
  const initial = {
    createGatewayLogLabelReader: async () => ({
      rules: async () => ({ success: true, result: [{ id: 'b'.repeat(32), name: 'Blocked policy' }] }),
      devices: async () => ({ success: true, result: [{ id: 'device-one', name: 'Laptop' }] }),
    }),
  } as unknown as CloudflareService;
  const saved = await readGatewayLogLabels(initial, accountId);
  assert.ok(saved.policies.some(policy => policy.name === 'Blocked policy'));
  assert.deepEqual(saved.devices, [{ id: 'device-one', name: 'Laptop' }]);

  const timedOut = {
    createGatewayLogLabelReader: async () => ({
      rules: async () => { throw new Error('request timed out'); },
      devices: async () => { throw new Error('request timed out'); },
    }),
  } as unknown as CloudflareService;
  assert.deepEqual(await readGatewayLogLabels(timedOut, accountId, saved), saved);
  assert.deepEqual(await readGatewayLogLabels({
    createGatewayLogLabelReader: async () => { throw new Error('credentials unavailable'); },
  } as unknown as CloudflareService, accountId, saved), saved);
});

test('Logs label cache keeps prior names after its next refresh times out', async () => {
  let fail = false;
  let release!: () => void;
  const stalled = new Promise<void>(resolve => { release = resolve; });
  const cloudflare = {
    getConfiguredAccountId: async () => 'a'.repeat(32),
    createGatewayLogLabelReader: async () => ({
      rules: async () => {
        if (fail) { await stalled; throw new Error('request timed out'); }
        return { success: true, result: [{ id: 'b'.repeat(32), name: 'Existing policy' }] };
      },
      devices: async () => {
        if (fail) { await stalled; throw new Error('request timed out'); }
        return { success: true, result: [{ id: 'device-one', name: 'Existing device' }] };
      },
    }),
  } as unknown as CloudflareService;
  const logs = new LogsService(cloudflare, {} as PrismaService);
  const first = await logs.getLabels();
  fail = true;
  (logs as unknown as { labelCache: { expiresAt: number } }).labelCache.expiresAt = 0;
  let timer!: ReturnType<typeof setTimeout>;
  try {
    const stale = await Promise.race([logs.getLabels(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The Logs page waited for Cloudflare labels.')), 1_000);
    })]);
    assert.deepEqual(stale, first);
  } finally {
    clearTimeout(timer);
    release();
  }
});
