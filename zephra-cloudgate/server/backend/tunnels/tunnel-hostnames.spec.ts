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
    publicUrl: JSON.stringify(hosts), dnsRecordId: JSON.stringify(refs), tunnelId: 'tunnel',
    logoUrl: null, nameManagedLocally: true, logoManagedLocally: true, accessAppId: null, createdAt: new Date(0), updatedAt: new Date(0),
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
  };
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
  } as unknown as CloudflareService;
  const findMany = (rows: Application[]) => structuredClone(rows).sort((a, b) => a.id.localeCompare(b.id));
  const prisma = {
    application: { findMany: async () => findMany(state.apps) },
    $transaction: async (execute: (client: unknown) => Promise<void>) => {
      const rows = structuredClone(state.apps);
      function update(id: string, data: Partial<Application>) {
        Object.assign(rows.find(row => row.id === id)!, data);
      }
      await execute({ application: {
        findMany: async () => findMany(rows),
        delete: async ({ where }: { where: { id: string } }) => rows.splice(rows.findIndex(row => row.id === where.id), 1),
        update: async ({ where, data }: { where: { id: string }; data: Partial<Application> }) => {
          if (state.failSave) { state.failSave = false; throw new Error('SQLite failure'); }
          update(where.id, data);
        },
        updateMany: async ({ where, data }: { where: { id: string }; data: Partial<Application> }) => {
          update(where.id, data);
          return { count: 1 };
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

test('keeps DNS and links when a sibling path rule still uses the hostname', async () => {
  const { state, service } = fixture();
  state.config.config.ingress.unshift({ hostname, path: '/api', service: origin });
  const preview = await service.preview('tunnel', deletion);
  assert.equal(preview.hostnameRetained, true);
  assert.ok(preview.applications.every(app => !app.canDelete));
  await service.apply('tunnel', { ...deletion, confirmation: preview.confirmation, deleteApplicationIds: [] });
  assert.deepEqual(state.writes, ['config']);
  assert.equal(state.config.config.ingress[0].path, '/api');
  assert.deepEqual(JSON.parse(state.apps[1].publicUrl!), ['https://' + hostname]);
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
