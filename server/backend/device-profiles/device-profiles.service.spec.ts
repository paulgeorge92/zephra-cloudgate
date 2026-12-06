import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareDeviceSettingsProfile } from '../cloudflare/cloudflare.types';
import type { PrismaService } from '../prisma.service';
import { DeviceProfilesService } from './device-profiles.service';

const account = 'a'.repeat(32);
const defaultId = '12345678-1234-4123-8123-123456789010';
const warpId = '12345678-1234-4123-8123-123456789011';
const browserId = '12345678-1234-4123-8123-123456789012';
const deviceId = '12345678-1234-7123-8123-123456789013';
const root = `https://api.cloudflare.com/client/v4/accounts/${account}`;

function fixture(t: TestContext) {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const profiles = new Map<string, CloudflareDeviceSettingsProfile & { provider_only?: string }>([
    ['default', { policy_id: defaultId, default: true, profile_type: 'warp', switch_locked: false }],
    [warpId, { policy_id: warpId, profile_type: 'warp', name: 'Office', enabled: true, precedence: 10,
      match: 'os.name == "windows"', exclude: [{ address: '10.0.0.0/8' }], provider_only: 'keep' }],
  ]);
  const network = { fallback: [{ suffix: 'office.example.test', dns_server: ['192.0.2.10'] }] };
  const usage = { groups: [] as { id: string; name: string; policy_ids: string[] }[], tests: [] as { test_id: string; name: string; target_policies: { id: string }[] }[],
    registrations: ['registration-1'], denyGroups: false, denyBrowserList: false, emptyBrowserList: 'array' as 'array' | 'null' | 'omitted' };
  const writes: { method: string; path: string; body: unknown }[] = [];

  axios.defaults.adapter = async config => {
    assert.ok(config.url?.startsWith(root));
    const path = config.url.slice(root.length);
    const method = config.method ?? 'get';
    const body = config.data === undefined ? undefined : JSON.parse(config.data);
    if (method !== 'get') writes.push({ method, path, body });
    const reply = (result: unknown, result_info?: object) => ({ config, status: 200, statusText: 'OK', headers: {}, data: { success: true, result, result_info } });
    if (path === '/devices/policies') {
      const { profile_type: type } = config.params;
      if (type === 'browser_extension' && usage.denyBrowserList) throw providerFailure(config, 403);
      const matching = [...profiles.values()].filter(profile => profile.profile_type === type);
      const info = { count: matching.length, page: 1, per_page: 20, total_count: profiles.size };
      if (type === 'browser_extension' && !matching.length && usage.emptyBrowserList !== 'array') {
        return reply(usage.emptyBrowserList === 'null' ? null : undefined, info);
      }
      return reply(matching, info);
    }
    if (path === '/devices/deployment-groups') {
      if (usage.denyGroups) throw providerFailure(config, 403);
      return reply(usage.groups);
    }
    if (path === '/dex/devices/dex_tests') return reply(usage.tests);
    if (path === '/devices/registrations') {
      assert.deepEqual([config.params['policy.id'], config.params.status, config.params.include], [warpId, 'active', 'policy']);
      const page = config.params.cursor ? usage.registrations.slice(1) : usage.registrations.slice(0, 1);
      return reply(page.map(registration => ({ id: registration, device: { id: deviceId, name: 'Office laptop' }, policy: { id: warpId } })), {
        total_count: usage.registrations.length, cursor: !config.params.cursor && usage.registrations.length > 1 ? 'next' : '',
      });
    }
    const pathSegments = path.split('/');
    assert.deepEqual(pathSegments.slice(1, 3), ['devices', 'policy']);
    const id = pathSegments[3] || 'default';
    if (method === 'post') {
      const created = { ...body, policy_id: browserId };
      profiles.set(browserId, created);
      return reply(created);
    }
    const current = profiles.get(id);
    if (!current) throw providerFailure(config, 404);
    if (pathSegments[4] === 'fallback_domains') {
      if (method === 'put') network.fallback = body;
      return reply(network.fallback);
    }
    if (method === 'patch') {
      if ('include' in body) delete current.exclude;
      if ('exclude' in body) delete current.include;
      Object.assign(current, body);
    }
    if (method === 'delete') profiles.delete(id);
    return reply(structuredClone(current));
  };

  const prisma = { configuration: { count: async () => 3, findMany: async () => [
    { name: 'cf_account_id', value: account }, { name: 'cf_email', value: 'admin@example.test' }, { name: 'cf_global_api_key', value: 'test-only' },
  ] } } as unknown as PrismaService;
  return { service: new DeviceProfilesService(new CloudflareService(prisma)), profiles, usage, writes };
}

function providerFailure(config: InternalAxiosRequestConfig, status: number) {
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, undefined,
    { config, status, statusText: String(status), headers: {}, data: { success: false, errors: [{ code: 1, message: 'Testing provider failure' }] } });
}

test('lists WARP and default profiles even when Browser Extension is denied, and opens the Default provider UUID', async t => {
  const { service, usage } = fixture(t);
  usage.denyBrowserList = true;
  const inventory = await service.list();
  assert.deepEqual(inventory.profiles.map(({ id, name }) => [id, name]), [[warpId, 'Office'], ['default', 'Default']]);
  assert.deepEqual(inventory.errors.map(({ scope }) => scope), ['browser_extension']);
  assert.equal((await service.findOne(defaultId)).id, 'default');
});

test('accepts empty and populated profile filters when Cloudflare reports an unfiltered total', async t => {
  const { service, profiles, usage } = fixture(t);
  for (const shape of ['array', 'null', 'omitted'] as const) {
    usage.emptyBrowserList = shape;
    const inventory = await service.list();
    assert.deepEqual(inventory.errors, [], shape);
    assert.deepEqual(inventory.profiles.map(({ id }) => id), [warpId, 'default'], shape);
  }

  profiles.set(browserId, { policy_id: browserId, name: 'Browser', profile_type: 'browser_extension' });
  const inventory = await service.list();
  assert.deepEqual(inventory.errors, []);
  assert.deepEqual(inventory.profiles.map(({ id }) => id), [warpId, 'default', browserId]);
});

test('creates an extension profile and patches only changed fields, preserving provider state and rejecting stale forms', async t => {
  const { service, profiles, writes } = fixture(t);
  const proxy = { proxy_enabled: false, proxy_control: 'locked' };
  await assert.rejects(service.create({ type: 'warp', settings: { name: 'Invalid', browser_extension_config: proxy } }), BadRequestException);
  const browser = await service.create({ type: 'browser_extension', settings: { name: 'Browser', enabled: false, browser_extension_config: proxy } });
  assert.equal(browser.id, browserId);
  assert.equal(browser.type, 'browser_extension');
  assert.deepEqual(writes[0], { method: 'post', path: '/devices/policy', body: { name: 'Browser', enabled: false, browser_extension_config: proxy, profile_type: 'browser_extension' } });
  const current = await service.findOne(warpId);
  const saved = await service.update(warpId, { revision: current.revision, settings: { name: current.name, precedence: 20 } });
  assert.equal(saved.settings.precedence, 20);
  assert.deepEqual(writes[1], { method: 'patch', path: `/devices/policy/${warpId}`, body: { precedence: 20 } });
  assert.equal(profiles.get(warpId)?.provider_only, 'keep');
  assert.equal(saved.settings.match, current.settings.match);
  await assert.rejects(service.update(warpId, { revision: current.revision, settings: { description: 'Stale' } }), ConflictException);
  await assert.rejects(service.update(warpId, { revision: saved.revision, settings: { profile_type: 'browser_extension' } }), BadRequestException);
  const defaults = await service.findOne('default');
  await service.update(defaultId, { revision: defaults.revision, settings: { switch_locked: true } });
  assert.deepEqual(writes[2], { method: 'patch', path: '/devices/policy', body: { switch_locked: true } });
  await assert.rejects(service.previewDeletion('default'), ConflictException);
});

test('writes only the selected Split Tunnel mode and separately saves and verifies the complete fallback list', async t => {
  const { service, writes } = fixture(t);
  const live = await service.getRouting(warpId);
  assert.equal(live.mode, 'exclude');
  await assert.rejects(service.updateRouting(warpId, { revision: live.revision, mode: 'include', routes: [{ host: '192.0.2.5', address: '192.0.2.5/32' }] }), BadRequestException);
  const routes = [{ address: '192.0.2.0/24' }, { host: '*.office.example.test' }];
  const edited = await service.updateRouting(warpId, { revision: live.revision, mode: 'include', routes });
  assert.equal(edited.mode, 'include');
  assert.deepEqual(edited.fallbackDomains, live.fallbackDomains);
  assert.deepEqual(writes[0], { method: 'patch', path: `/devices/policy/${warpId}`, body: { include: routes } });
  await assert.rejects(service.updateFallback(warpId, { revision: live.revision, domains: [] }), ConflictException);
  const updated = await service.updateFallback(warpId, { revision: edited.revision, domains: [] });
  assert.deepEqual(updated.fallbackDomains, []);
  assert.deepEqual(writes[1], { method: 'put', path: `/devices/policy/${warpId}/fallback_domains`, body: [] });
});

test('deletion protects references and inaccessible checks, previews registrations, and requires a fresh confirmation before the Cloudflare delete', async t => {
  const { service, usage, profiles, writes } = fixture(t);
  usage.groups = [{ id: 'rollout', name: 'Test rollout', policy_ids: [warpId] }];
  usage.tests = [{ test_id: 'direct-test', name: 'HTTP test', target_policies: [{ id: warpId }] }];
  profiles.get(warpId)!.target_tests = [{ id: 'legacy-test', name: 'Legacy test' }];
  const blocked = await service.previewDeletion(warpId);
  assert.deepEqual(blocked.references.map(({ name }) => name).sort(), ['HTTP test', 'Legacy test', 'Test rollout']);
  assert.equal(blocked.confirmation, undefined);
  await assert.rejects(service.remove(warpId, { confirmation: 'guessed', acknowledged: true }), ConflictException);
  usage.groups = [];
  usage.tests = [];
  profiles.get(warpId)!.target_tests = [];
  usage.denyGroups = true;
  await assert.rejects(service.previewDeletion(warpId), ForbiddenException);
  usage.denyGroups = false;
  const ready = await service.previewDeletion(warpId);
  assert.deepEqual(ready.registrations.map(({ id }) => id), ['registration-1']);
  await assert.rejects(service.remove(warpId, { confirmation: ready.confirmation }), BadRequestException);
  usage.registrations.push('registration-2');
  await assert.rejects(service.remove(warpId, { confirmation: ready.confirmation, acknowledged: true }), ConflictException);
  assert.deepEqual(writes, []);
  const fresh = await service.previewDeletion(warpId);
  assert.equal(fresh.registrations.length, 2);
  assert.deepEqual(await service.remove(warpId, { confirmation: fresh.confirmation, acknowledged: true }), { id: warpId });
  assert.deepEqual(writes, [{ method: 'delete', path: `/devices/policy/${warpId}`, body: undefined }]);
});
