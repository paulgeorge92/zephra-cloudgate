import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import type { Application } from '@prisma/client';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication, CloudflareDNSRecord, CloudflareResponse, CloudflareTunnelConfig } from '../cloudflare/cloudflare.types';
import type { PrismaService } from '../prisma.service';
import { ApplicationExposureTypeEnum as Exposure, type TunnelHostnameChange } from '../shared/types';
import { TunnelHostnamesService } from './tunnel-hostnames.service';

const hostname = 'wiki.example.test';
const other = 'docs.example.test';
const origin = 'http://wiki.internal:8080';
const selected = { hostname, service: origin, originRequest: { noTLSVerify: true } };
const deletion: TunnelHostnameChange = { action: 'delete', rule: selected };
const rename: TunnelHostnameChange = { action: 'edit', rule: selected, replacement: { hostname: 'new.example.test', service: origin } };

function dns(id: string, name: string, content = 'tunnel.cfargotunnel.com') {
  return { id, name, content, type: 'CNAME', proxied: true, ttl: 1, comment: 'owner', tags: ['tag:value'], settings: {}, created_on: '', modified_on: '' };
}

function row(id: string, hosts: string[], refs: string[]): Application {
  return {
    id, name: id, exposureType: Exposure.PUBLIC, destinationType: 'URI', destinationUrl: origin,
    publicUrl: JSON.stringify(hosts), sharedPublicHostnames: null, dnsRecordId: JSON.stringify(refs), tunnelId: 'tunnel',
    logoUrl: null, nameManagedLocally: true, logoManagedLocally: true, accessAppId: null, createdAt: new Date(0), updatedAt: new Date(0),
    managedResources: null, deletionProgress: null,
  };
}

function ok<T>(result: T): CloudflareResponse<T> {
  return { success: true, result: structuredClone(result), errors: [], messages: [] };
}

function status(code: number, pattern: RegExp) {
  return (error: unknown) => error instanceof HttpException && error.getStatus() === code && pattern.test(error.message);
}

function fixture() {
  const state = {
    config: { source: 'cloudflare', version: 1, config: {
      originRequest: { connectTimeout: 12 },
      ingress: [selected, { hostname: other, service: origin }, { service: 'http_status:404' }],
    } } as CloudflareTunnelConfig,
    records: [dns('old-dns', hostname), dns('other-dns', other)],
    apps: [
      row('drop', [hostname], ['old-dns']),
      row('keep', ['https://' + hostname], ['old-dns']),
      row('multi', [hostname, other], ['old-dns', 'other-dns']),
    ],
    access: [] as (CloudflareAccessApplication & { id: string })[],
    zoneAccess: [] as (CloudflareAccessApplication & { id: string })[],
    writes: [] as string[],
    failSave: false,
    failAccess: false,
    failRestore: false,
  };
  const accessApps = (zoneId?: string) => zoneId ? state.zoneAccess : state.access;
  const cloudflare = {
    getTunnelConfig: async () => ok(state.config),
    updateTunnelConfig: async (_id: string, config: CloudflareTunnelConfig['config']) => {
      state.writes.push('config');
      state.config = { ...state.config, config: structuredClone(config), version: state.config.version + 1 };
      return ok(state.config);
    },
    getZones: async () => ok([{ id: 'zone', name: 'example.test' }]),
    getDnsRecords: async (_zone: string, host: string) => ok(state.records.filter(record => record.name === host)),
    createDnsRecord: async (_zone: string, data: CloudflareDNSRecord) => {
      state.writes.push('create:' + data.name);
      const created = { ...dns('created-' + data.name, data.name), ...data };
      state.records.push(created);
      return ok(created);
    },
    deleteDnsRecord: async (_zone: string, id: string) => {
      state.writes.push('delete:' + id);
      state.records = state.records.filter(record => record.id !== id);
      return ok({ id });
    },
    getAllAccessApps: async () => structuredClone(state.access),
    getAllZoneAccessApps: async () => structuredClone(state.zoneAccess),
    getAccessApp: async (id: string, zoneId?: string) => ok(accessApps(zoneId).find(item => item.id === id)),
    updateAccessApp: async (id: string, data: CloudflareAccessApplication, zoneId?: string) => {
      if (state.failAccess) throw new Error('Access update failed');
      const apps = accessApps(zoneId);
      const updated = { ...data, id };
      apps[apps.findIndex(item => item.id === id)] = updated;
      state.writes.push('access-update:' + id);
      return ok(updated);
    },
    deleteAccessApp: async (id: string, zoneId?: string) => {
      const apps = accessApps(zoneId);
      apps.splice(apps.findIndex(item => item.id === id), 1);
      state.writes.push('access-delete:' + id);
      return ok(null);
    },
    createAccessApp: async (data: CloudflareAccessApplication, zoneId?: string) => {
      if (state.failRestore) throw new Error('Access restore failed');
      const restored = { ...data, id: 'restored-access' };
      accessApps(zoneId).push(restored);
      state.writes.push('access-restore');
      return ok(restored);
    },
  } as unknown as CloudflareService;
  const findMany = (rows: Application[]) => structuredClone(rows).sort((a, b) => a.id.localeCompare(b.id));
  const prisma = {
    application: { findMany: async () => findMany(state.apps) },
    $transaction: async (execute: (client: unknown) => Promise<void>) => {
      const rows = structuredClone(state.apps);
      function update(id: string, data: Partial<Application>) {
        Object.assign(rows.find(row => row.id === id)!, data);
      }
      await execute({ unpublishedTunnelHostname: { upsert: async () => undefined }, application: {
        findMany: async () => findMany(rows),
        delete: async ({ where }: { where: { id: string } }) => rows.splice(rows.findIndex(row => row.id === where.id), 1),
        update: async ({ where, data }: { where: { id: string }; data: Partial<Application> }) => {
          if (state.failSave) { state.failSave = false; throw new Error('SQLite failure'); }
          update(where.id, data);
        },
        updateMany: async ({ where, data }: { where: { id?: string; accessAppId?: { in: string[] } }; data: Partial<Application> }) => {
          const matching = rows.filter(row => row.id === where.id || (row.accessAppId && where.accessAppId?.in.includes(row.accessAppId)));
          matching.forEach(row => update(row.id, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined))));
          return { count: matching.length };
        },
      } });
      state.apps = rows;
    },
  } as unknown as PrismaService;
  return { state, service: new TunnelHostnamesService(prisma, cloudflare) };
}

test('previews a deletion, deletes only the selected single-host app, and reconciles kept apps', async () => {
  const { state, service } = fixture();
  const preview = await service.preview('tunnel', deletion);
  assert.equal(preview.dnsToRemove, hostname);
  assert.deepEqual(preview.applications.map(app => [app.id, app.canDelete, app.otherHostnames]), [
    ['drop', true, []], ['keep', true, []], ['multi', false, [other]],
  ]);
  assert.deepEqual(state.writes, []);
  await assert.rejects(service.apply('tunnel', { ...deletion, confirmation: preview.confirmation, deleteApplicationIds: ['multi'] }),
    status(400, /sole hostname/));
  await service.apply('tunnel', { ...deletion, confirmation: preview.confirmation, deleteApplicationIds: ['drop'] });
  assert.deepEqual(state.config.config, { originRequest: { connectTimeout: 12 }, ingress: [
    { hostname: other, service: origin }, { service: 'http_status:404' },
  ] });
  assert.deepEqual(state.records.map(record => record.name), [other]);
  assert.deepEqual(state.apps.map(app => [app.id, app.exposureType, JSON.parse(app.publicUrl!)]), [
    ['keep', Exposure.LOCAL, []], ['multi', Exposure.PUBLIC, [other]],
  ]);
  assert.equal(state.apps[0].tunnelId, null);
  assert.deepEqual(JSON.parse(state.apps[1].dnsRecordId!), ['other-dns']);
});

test('replaces a hostname and reuses app IDs, ingress options, and DNS settings', async () => {
  const { state, service } = fixture();
  const preview = await service.preview('tunnel', rename);
  assert.equal(preview.dnsToCreate, 'new.example.test');
  await service.apply('tunnel', { ...rename, confirmation: preview.confirmation, deleteApplicationIds: [] });
  assert.deepEqual(state.writes, ['config', 'create:new.example.test', 'delete:old-dns']);
  assert.deepEqual(state.config.config.ingress[0], { ...selected, hostname: 'new.example.test' });
  assert.equal(state.records.find(record => record.name === 'new.example.test')?.comment, 'owner');
  assert.deepEqual(state.apps.map(app => app.id), ['drop', 'keep', 'multi']);
  assert.deepEqual(JSON.parse(state.apps[1].publicUrl!), ['https://new.example.test']);
  assert.deepEqual(JSON.parse(state.apps[2].publicUrl!), ['new.example.test', other]);
  assert.deepEqual(JSON.parse(state.apps[2].dnsRecordId!), ['other-dns', 'created-new.example.test']);
});

test('keeps DNS and hostname links for an origin-only edit', async () => {
  const { state, service } = fixture();
  const change: TunnelHostnameChange = { action: 'edit', rule: selected, replacement: { hostname, service: 'http://another:8081' } };
  const preview = await service.preview('tunnel', change);
  assert.equal(preview.dnsToRemove, undefined);
  assert.ok(preview.applications.every(app => !app.canDelete));
  await service.apply('tunnel', { ...change, confirmation: preview.confirmation, deleteApplicationIds: [] });
  assert.deepEqual(state.writes, ['config']);
  assert.equal(state.apps[0].destinationUrl, 'http://another:8081');
  assert.equal(state.apps[2].destinationUrl, '');
  assert.deepEqual(JSON.parse(state.apps[2].publicUrl!), [hostname, other]);
});

test('deletes all exact hostname rules, including sibling path rules, and reconciles the apps', async () => {
  const { state, service } = fixture();
  state.config.config.ingress.unshift({ hostname, path: '/api', service: origin });
  const preview = await service.preview('tunnel', deletion);
  assert.equal(preview.hostnameRetained, false);
  assert.equal(preview.removedRuleCount, 2);
  assert.deepEqual(preview.applications.filter(app => app.canDelete).map(app => app.id), ['drop', 'keep']);
  await service.apply('tunnel', { ...deletion, confirmation: preview.confirmation, deleteApplicationIds: ['drop'] });
  assert.deepEqual(state.writes, ['config', 'delete:old-dns']);
  assert.ok(state.config.config.ingress.every(rule => rule.hostname !== hostname));
  assert.deepEqual(state.apps.map(app => [app.id, JSON.parse(app.publicUrl!)]), [['keep', []], ['multi', [other]]]);
});

test('previews and unpublishes Access apps, including account-only and zone apps, and clears a retained local link', async () => {
  const { state, service } = fixture();
  const dedicated = { id: 'single-access', name: 'Single', type: 'bookmark', domain: hostname + '/admin' } as const;
  const privateDestination = { type: 'private', cidr: '192.168.1.2/32', port_range: '443' } as const;
  const otherDestination = { type: 'public', uri: other, overrides: [{ behavior: 'public', path_pattern: '/status' }] } as const;
  state.apps[1].accessAppId = dedicated.id;
  state.access.push(dedicated, { id: 'only-in-cloudflare', name: 'Orphan Access', type: 'self_hosted', domain: hostname });
  state.zoneAccess.push(
    { id: 'multi-access', name: 'Multi', type: 'self_hosted', domain: hostname, policies: [{ id: 'policy' }],
      destinations: [{ type: 'public', uri: hostname }, { type: 'public', uri: hostname + '/api' },
        { ...otherDestination, overrides: [...otherDestination.overrides] }, privateDestination] },
    { id: 'legacy-access', name: 'Legacy', type: 'self_hosted', domain: hostname, self_hosted_domains: [hostname, '*.example.test'] },
    { id: 'wildcard', name: 'Wildcard only', type: 'self_hosted', domain: '*.example.test' },
  );
  const preview = await service.preview('tunnel', deletion);
  assert.deepEqual(preview.accessApplications.map(app => [app.id, app.action]), [
    ['legacy-access', 'update'], ['multi-access', 'update'], ['only-in-cloudflare', 'delete'], ['single-access', 'delete'],
  ]);
  await service.apply('tunnel', { ...deletion, confirmation: preview.confirmation, deleteApplicationIds: [] });
  assert.deepEqual(state.writes, ['config', 'delete:old-dns', 'access-update:legacy-access', 'access-update:multi-access',
    'access-delete:only-in-cloudflare', 'access-delete:single-access']);
  assert.deepEqual(state.access, []);
  const multi = state.zoneAccess.find(app => app.id === 'multi-access')!;
  assert.equal(multi.domain, other);
  assert.deepEqual(multi.destinations, [otherDestination, privateDestination]);
  assert.deepEqual(multi.policies, [{ id: 'policy' }]);
  assert.deepEqual(state.zoneAccess.find(app => app.id === 'legacy-access')?.self_hosted_domains, ['*.example.test']);
  assert.equal(state.zoneAccess.find(app => app.id === 'wildcard')?.domain, '*.example.test');
  assert.equal(state.apps.find(app => app.id === 'keep')?.accessAppId, null);
});

test('rejects stale Access previews and leaves Access intact if DNS points outside the tunnel', async () => {
  const { state, service } = fixture();
  state.access.push({ id: 'access', name: 'Original', type: 'self_hosted', domain: hostname });
  const preview = await service.preview('tunnel', deletion);
  state.access[0].name = 'Renamed';
  await assert.rejects(service.apply('tunnel', { ...deletion, confirmation: preview.confirmation, deleteApplicationIds: [] }),
    status(409, /Access app changed/));
  state.records[0].content = 'elsewhere.example.test';
  await assert.rejects(service.preview('tunnel', deletion), status(409, /DNS pointing outside/));
  assert.deepEqual(state.writes, []);
});

test('restores Access before restoring routing and repairs the local link after SQLite failure', async () => {
  const { state, service } = fixture();
  state.apps[1].accessAppId = 'access';
  state.access.push({ id: 'access', name: 'Original', type: 'self_hosted', domain: hostname, policies: [{ id: 'policy' }] });
  const preview = await service.preview('tunnel', deletion);
  state.failSave = true;
  await assert.rejects(service.apply('tunnel', { ...deletion, confirmation: preview.confirmation, deleteApplicationIds: [] }),
    status(502, /recreated with a new application ID/));
  assert.deepEqual(state.writes, ['config', 'delete:old-dns', 'access-delete:access', 'access-restore', 'create:' + hostname, 'config']);
  assert.equal(state.apps[1].accessAppId, 'restored-access');
  assert.deepEqual(state.access[0].policies, [{ id: 'policy' }]);
});

test('keeps local records on Access failure and leaves the route offline if Access cannot be restored', async () => {
  const { state, service } = fixture();
  state.access.push({ id: 'access', name: 'Multi', type: 'self_hosted', domain: hostname, self_hosted_domains: [hostname, other] });
  const before = structuredClone(state.apps.map(app => app.publicUrl));
  const preview = await service.preview('tunnel', deletion);
  state.failAccess = true;
  await assert.rejects(service.apply('tunnel', { ...deletion, confirmation: preview.confirmation, deleteApplicationIds: [] }),
    status(502, /could not update the affected Access application/));
  assert.deepEqual(state.apps.map(app => app.publicUrl), before);
  assert.ok(state.config.config.ingress.some(rule => rule.hostname === hostname));

  state.access[0].self_hosted_domains = [hostname];
  const nextPreview = await service.preview('tunnel', deletion);
  state.failSave = state.failRestore = true;
  await assert.rejects(service.apply('tunnel', { ...deletion, confirmation: nextPreview.confirmation, deleteApplicationIds: [] }),
    status(502, /could not be safely restored/));
  assert.deepEqual(state.apps.map(app => app.publicUrl), before);
  assert.ok(!state.config.config.ingress.some(rule => rule.hostname === hostname));
  assert.ok(!state.records.some(record => record.name === hostname));
});

test('refuses conflicting DNS, Access coverage gaps, and stale application previews', async () => {
  const { state, service } = fixture();
  state.records.push(dns('external', 'new.example.test', 'elsewhere.example.test'));
  await assert.rejects(service.preview('tunnel', rename), status(409, /already has a DNS record/));
  state.records.pop();
  state.access.push({ id: 'access', type: 'self_hosted', name: 'Single host Access', domain: hostname });
  await assert.rejects(service.preview('tunnel', rename), status(409, /equivalent Cloudflare Access coverage/));
  state.access[0].destinations = [{ type: 'public', uri: hostname }, { type: 'public', uri: 'new.example.test' }];
  state.zoneAccess.push({ id: 'zone-access', type: 'self_hosted', name: 'Other Access', domain: 'new.example.test' });
  await assert.rejects(service.preview('tunnel', rename), status(409, /overlaps a different Cloudflare Access/));
  state.zoneAccess.pop();
  const preview = await service.preview('tunnel', rename);
  state.apps[2].publicUrl = JSON.stringify([hostname, other, 'third.example.test']);
  await assert.rejects(service.apply('tunnel', { ...rename, confirmation: preview.confirmation, deleteApplicationIds: [] }),
    status(409, /changed/));
  assert.deepEqual(state.writes, []);
});

test('restores Cloudflare and repairs the old DNS reference when local reconciliation fails', async () => {
  const { state, service } = fixture();
  const before = structuredClone(state.config.config);
  const preview = await service.preview('tunnel', rename);
  state.failSave = true;
  await assert.rejects(service.apply('tunnel', { ...rename, confirmation: preview.confirmation, deleteApplicationIds: [] }),
    status(502, /restored/));
  assert.deepEqual(state.config.config, before);
  assert.deepEqual(state.records.map(record => record.name).sort(), [other, hostname]);
  assert.deepEqual(JSON.parse(state.apps[0].publicUrl!), [hostname]);
  assert.deepEqual(JSON.parse(state.apps[0].dnsRecordId!), ['created-' + hostname]);
});
