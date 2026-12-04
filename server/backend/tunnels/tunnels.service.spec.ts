import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadGatewayException, NotFoundException } from '@nestjs/common';
import { CloudflareRequestError, type CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareResponse, CloudflareTunnel } from '../cloudflare/cloudflare.types';
import type { PrismaService } from '../prisma.service';
import { TunnelsService } from './tunnels.service';

function reply<T>(result: T): CloudflareResponse<T> {
  return { success: true, result, errors: [], messages: [] };
}

function tunnel(id: string, status?: string): CloudflareTunnel {
  return { id, name: id, status, deleted_at: null } as CloudflareTunnel;
}

test('counts SQLite applications once per linked tunnel without reading ingress', async t => {
  const applications = [
    { tunnelId: 'tunnel-a' },
    { tunnelId: '["tunnel-a","TUNNEL-A"," tunnel-b ","tunnel-b"]' },
    { tunnelId: '"tunnel-b"' },
    { tunnelId: JSON.stringify('["tunnel-b"]') },
    { tunnelId: '["broken"' },
    { tunnelId: 'tunnel-elsewhere' },
  ];
  const findMany = t.mock.fn(async () => applications);
  const getTunnelConfig = t.mock.fn(async () => { throw new Error('Ingress unavailable'); });
  const getTunnels = t.mock.fn(async () => ({
    ...reply([tunnel('tunnel-a', 'degraded'), tunnel('tunnel-b', 'healthy'), tunnel('tunnel-z', 'inactive')]),
    result_info: { page: 2, per_page: 3, count: 3, total_count: 6, total_pages: 2 },
  }));
  const cloudflare = {
    getTunnels, getTunnelConfig, getPrivateNetworks: async () => { throw new Error('Route API unavailable'); },
  } as unknown as CloudflareService;
  const prisma = { application: { findMany } } as unknown as PrismaService;
  const service = new TunnelsService(prisma, cloudflare);

  const result = await service.findAll(2, 3);
  assert.equal(getTunnelConfig.mock.callCount(), 0);
  assert.deepEqual(findMany.mock.calls[0].arguments, [{ where: { tunnelId: { not: null } }, select: { tunnelId: true } }]);
  assert.deepEqual(getTunnels.mock.calls[0].arguments, [2, 3]);
  assert.equal(result.result_info?.page, 2);
  assert.deepEqual(result.result.map(({ id, applicationCount, health }) => [id, applicationCount, health]), [
    ['tunnel-a', 2, 'DEGRADED'], ['tunnel-b', 3, 'HEALTHY'], ['tunnel-z', 0, 'INACTIVE'],
  ]);
  assert.ok(result.result.every(tunnel => tunnel.routes === undefined));
});

test('looks up health directly and distinguishes Cloudflare status, missing tunnels and failed reads', async t => {
  const statuses = [
    ['healthy', 'HEALTHY', 'CONNECTED'], ['degraded', 'DEGRADED', 'CONNECTED'], ['down', 'DOWN', 'DISCONNECTED'],
    ['inactive', 'INACTIVE', 'DISCONNECTED'], ['future-status', 'UNAVAILABLE', 'DISCONNECTED'],
    [undefined, 'UNAVAILABLE', 'DISCONNECTED'],
  ] as const;
  const getTunnels = t.mock.fn(async () => { throw new Error('No paginated list should be used'); });
  const getTunnelToken = t.mock.fn(async () => { throw new Error('No token should be read'); });
  let remote = reply(tunnel('linked-tunnel'));
  let failure: Error | undefined;
  const cloudflare = {
    getTunnels, getTunnelToken, getTunnel: async (id: string) => {
      assert.equal(id, 'linked-tunnel');
      if (failure) throw failure;
      return remote;
    },
  } as unknown as CloudflareService;
  const service = new TunnelsService({} as PrismaService, cloudflare);
  for (const [provider, expected, compatibility] of statuses) {
    remote = reply(tunnel('linked-tunnel', provider));
    const result = await service.findOne('linked-tunnel');
    assert.equal(result.health, expected);
    assert.equal(result.status, compatibility);
    assert.equal(result.token, undefined);
  }
  assert.equal(getTunnels.mock.callCount(), 0);
  assert.equal(getTunnelToken.mock.callCount(), 0);

  remote = reply({ ...tunnel('linked-tunnel', 'down'), deleted_at: '2026-12-04T00:00:00Z' });
  await assert.rejects(service.findOne('linked-tunnel'), NotFoundException);
  remote = reply(tunnel('wrong-tunnel', 'healthy'));
  await assert.rejects(service.findOne('linked-tunnel'), BadGatewayException);
  failure = new CloudflareRequestError('Not found', 404);
  await assert.rejects(service.findOne('linked-tunnel'), NotFoundException);
  failure = new CloudflareRequestError('Provider unavailable', 503);
  await assert.rejects(service.findOne('linked-tunnel'), BadGatewayException);
});

test('an unavailable application count is distinct from a verified zero', async () => {
  const prisma = { application: { findMany: async () => { throw new Error('SQLite unavailable'); } } } as unknown as PrismaService;
  const cloudflare = {
    getTunnels: async () => reply([tunnel('tunnel-a', 'healthy')]), getPrivateNetworks: async () => reply([]),
  } as unknown as CloudflareService;
  const service = new TunnelsService(prisma, cloudflare);
  const { result } = await service.findAll();
  assert.equal(result[0].applicationCount, undefined);
  assert.equal(result[0].health, 'HEALTHY');
});
