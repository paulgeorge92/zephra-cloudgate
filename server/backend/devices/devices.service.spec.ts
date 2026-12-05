import assert from 'node:assert/strict';
import { test } from 'node:test';
import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { BadGatewayException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma.service';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { DevicesService } from './devices.service';

const account = 'a'.repeat(32);
const deviceId = '12345678-1234-7123-8123-123456789012';
const root = `https://api.cloudflare.com/client/v4/accounts/${account}`;
const inventoryPath = `${root}/devices/physical-devices`;
const fleetPath = `${root}/dex/devices/${deviceId}/fleet-status`;
const profile = { id: 'profile-id', name: 'Office devices', default: false };
const device = {
  id: deviceId, name: 'Office laptop', active_registrations: 0, manufacturer: 'Example', model: 'Portable',
  tags: { team: 'office' }, last_seen_user: { email: 'person@example.test' }, last_seen_registration: { policy: profile },
};

function createService() {
  const prisma = { configuration: {
    count: async () => 3,
    findMany: async () => [
      { name: 'cf_account_id', value: account }, { name: 'cf_email', value: 'admin@example.test' },
      { name: 'cf_global_api_key', value: 'test-only' },
    ],
  } } as unknown as PrismaService;
  return new DevicesService(new CloudflareService(prisma));
}

function response(config: InternalAxiosRequestConfig, data: unknown, status = 200): AxiosResponse {
  return { config, status, statusText: String(status), headers: {}, data };
}

function envelope(result: unknown, result_info?: object) {
  return { success: true, errors: [], messages: [], result, result_info };
}

test('inventory searches and pages physical devices, keeping missing last seen distinct from telemetry', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const service = createService();
  const requests: unknown[] = [];
  axios.defaults.adapter = async config => {
    requests.push([config.method, config.url, config.params]);
    if (config.url === inventoryPath) return response(config, envelope([{ ...device, active_registrations: 1 }], { cursor: 'next-page' }));
    return response(config, envelope({ ...device, public_ip: '192.0.2.1', serial_number: 'example-id' }));
  };

  const inventory = await service.findAll('laptop', 'previous-page');
  assert.equal(inventory.nextCursor, 'next-page');
  assert.equal(inventory.result?.[0].last_seen_at, null);
  assert.equal(inventory.result?.[0].profile?.name, profile.name);
  assert.equal(inventory.result?.[0].active_registrations, 1);

  const detail = await service.findOne(deviceId);
  assert.deepEqual(detail.tags, { team: 'office' });
  assert.equal(detail.public_ip, '192.0.2.1');
  assert.equal(detail.serial_number, 'example-id');
  assert.equal(detail.active_registrations, 0);
  assert.deepEqual(requests, [
    ['get', inventoryPath, { search: 'laptop', cursor: 'previous-page', per_page: 30, sort_by: 'created_at',
      sort_order: 'desc', active_registrations: 'only', include: 'last_seen_registration.policy' }],
    ['get', `${inventoryPath}/${deviceId}`, { include: 'last_seen_registration.policy' }],
  ]);
});

test('inventory removes repeated Cloudflare IDs and inactive records while preserving same-name active devices', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const service = createService();
  const active = { ...device, id: 'abcd5678-1234-7123-8123-123456789012', active_registrations: 1 };
  const sameName = { ...active, id: 'abcd5678-1234-7123-8123-123456789013' };
  const latest = '2026-12-05T10:00:00.000Z';
  axios.defaults.adapter = async config => response(config, envelope([
    { ...active, id: active.id.toUpperCase(), last_seen_at: '2026-12-05T09:00:00.000Z' },
    { ...active, last_seen_at: latest },
    { ...active, active_registrations: 0 },
    { ...device, id: 'abcd5678-1234-7123-8123-123456789014' },
    { ...active, id: 'abcd5678-1234-7123-8123-123456789015', deleted_at: latest },
    sameName,
  ], { cursor: 'next-page' }));

  const inventory = await service.findAll();
  assert.deepEqual(inventory.result?.map(({ id, name, last_seen_at }) => [id, name, last_seen_at]), [
    [active.id, device.name, latest],
    [sameName.id, device.name, null],
  ]);
  assert.equal(inventory.nextCursor, 'next-page');
});

test('live telemetry accepts both DEX response shapes, preserves zero and false, and drops stale samples', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const service = createService();
  const timestamp = new Date(Date.now() - 30_000).toISOString();
  const sample = { deviceId, timestamp, status: 'connected', estimatedLossPct: 0, switchLocked: false,
    rtt: { rttUs: { upstream: 1250 } }, personEmail: 'unneeded@example.test', cpuPctByApp: [{ name: 'Private app' }],
    ispIpv4: { address: '192.0.2.2', aso: 'Example ISP', location: { city: 'Example', zip: 'unneeded' } },
  };
  const replies = [sample, envelope(sample), envelope(null), envelope({ ...sample, timestamp: new Date(Date.now() - 3_700_000).toISOString() })];
  axios.defaults.adapter = async config => {
    assert.equal(config.url, `${fleetPath}/live`);
    assert.deepEqual(config.params, { since_minutes: 60 });
    return response(config, replies.shift());
  };

  const telemetry = await service.getTelemetry(deviceId);
  assert.deepEqual(await service.getTelemetry(deviceId), telemetry);
  assert.equal(telemetry?.status, 'connected');
  assert.equal(telemetry?.estimatedLossPct, 0);
  assert.equal(telemetry?.switchLocked, false);
  assert.equal(telemetry?.upstreamRttMs, 1.25);
  assert.equal(telemetry?.ispAddresses[0].organization, 'Example ISP');
  assert.equal(Object.hasOwn(telemetry ?? {}, 'personEmail'), false);
  assert.equal(Object.hasOwn(telemetry ?? {}, 'cpuPctByApp'), false);
  assert.equal(await service.getTelemetry(deviceId), null);
  assert.equal(await service.getTelemetry(deviceId), null);
});

test('registration pagination, hourly WARP history, and synthetic results stay scoped to the device', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const service = createService();
  const timestamp = new Date(Date.now() - 30_000).toISOString();
  axios.defaults.adapter = async config => {
    if (config.url === `${root}/devices/registrations`) {
      const { cursor, ...params } = config.params;
      assert.deepEqual(params, { 'device.id': deviceId, status: 'all', include: 'policy', sort_by: 'last_seen_at', sort_order: 'desc', per_page: 100 });
      const row = { id: cursor ? 'revoked-id' : 'active-id', device: { id: deviceId, client_version: '2.0' },
        policy: profile, virtual_ipv4: '192.0.2.3', key: 'unneeded', revoked_at: cursor ? timestamp : undefined };
      return response(config, envelope([row], { cursor: cursor ? '' : 'next-registration' }));
    }
    if (config.url === `${fleetPath}/over-time`) {
      const { interval, from, to } = config.params;
      assert.equal(interval, 'hour');
      assert.equal(Date.parse(to) - Date.parse(from), 24 * 60 * 60 * 1000);
      return response(config, envelope({ over_time: { status: [{ timestamp, value: 'disconnected' }],
        rtt: [{ timestamp, value: { rttUs: { upstream: 20_000 } } }], mode: [{ timestamp, value: null }] } }));
    }
    assert.equal(config.url, `${root}/dex/tests/overview`);
    assert.equal(config.params.deviceId, deviceId);
    const result = config.params.page === 1 ? { id: 'http-test', name: 'Web health', kind: 'http', httpResults: {
      resourceFetchTime: { avgMs: 50, overTime: { values: [{ timestamp, avgMs: 55 }] } },
    } } : { id: 'traceroute-test', name: 'Route health', kind: 'traceroute', tracerouteResults: { roundTripTime: { avgMs: 8 } } };
    return response(config, envelope({ tests: [result, { id: 'no-result', name: 'Unmeasured', kind: 'http' }] }, { total_pages: 2 }));
  };

  const registrations = await service.getRegistrations(deviceId);
  assert.deepEqual(registrations.map(({ status }) => status), ['active', 'revoked']);
  assert.equal(registrations[0].profile?.name, profile.name);
  assert.equal(registrations[0].virtual_ipv4, '192.0.2.3');
  assert.equal(Object.hasOwn(registrations[0], 'key'), false);
  assert.deepEqual((await service.getHistory(deviceId)).points.map(({ timestamp, status, upstreamRttMs }) => ({ timestamp, status, upstreamRttMs })), [
    { timestamp, status: 'disconnected', upstreamRttMs: 20 },
  ]);
  assert.deepEqual((await service.getSyntheticTests(deviceId)).map(({ kind, averageMs, latestMs }) => [kind, averageMs, latestMs]), [
    ['http', 50, 55], ['traceroute', 8, undefined],
  ]);
});

test('permission errors, missing inventory, and data for another device do not look like missing telemetry', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const service = createService();
  axios.defaults.adapter = async config => {
    const status = config.url?.startsWith(fleetPath) ? 403 : 404;
    throw new AxiosError('Rejected', 'ERR_BAD_REQUEST', config, undefined, response(config, { errors: [{ code: 1, message: 'private provider body' }] }, status));
  };
  await assert.rejects(service.getTelemetry(deviceId), ForbiddenException);
  await assert.rejects(service.findOne(deviceId), NotFoundException);

  axios.defaults.adapter = async config => response(config, envelope([{ id: 'different-registration', device: { id: 'different-device' } }]));
  await assert.rejects(service.getRegistrations(deviceId), BadGatewayException);
});
