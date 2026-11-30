import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import type { Application } from '@prisma/client';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication, CloudflareDNSRecord, CloudflareResponse, CloudflareTunnelConfig } from '../cloudflare/cloudflare.types';
import type { PrismaService } from '../prisma.service';
import { ApplicationExposureTypeEnum as Exposure } from '../shared/types';
import { ApplicationEditService } from './application-edit.service';

const oldHost = 'old.example.test';
const newHost = 'new.example.test';
const changedAt = new Date('2026-11-30T00:00:00.000Z');
const edit = { publicUrl: [newHost], confirmRoutingChange: true, expectedUpdatedAt: changedAt.toISOString() };

function response<T>(result: T): CloudflareResponse<T> {
  return { success: true, result: structuredClone(result), errors: [], messages: [] };
}

function dnsRecord(id: string, name: string, content = 'tunnel-a.cfargotunnel.com'): CloudflareDNSRecord {
  return { id, name, content, type: 'CNAME', proxied: true, ttl: 1, settings: {}, tags: [], created_on: '', modified_on: '' };
}

function fixture() {
  const row = {
    id: 'local-id', name: 'App', logoUrl: null, nameManagedLocally: true, logoManagedLocally: true,
    destinationType: 'URI', destinationUrl: 'http://origin:8080',
    exposureType: Exposure.PUBLIC_WITH_ACCESS, accessAppId: 'existing-access', tunnelId: 'tunnel-a',
    publicUrl: JSON.stringify([oldHost]), dnsRecordId: 'original-dns', createdAt: changedAt, updatedAt: changedAt,
  } as Application;
  const ingress = [
    { hostname: oldHost, service: row.destinationUrl, originRequest: { noTLSVerify: true } },
    { hostname: 'other.example.test', service: 'http://other' },
    { service: 'http_status:404' },
  ];
  const state = {
    row,
    records: [dnsRecord('original-dns', oldHost)],
    tunnel: { version: 1, config: { ingress, originRequest: { connectTimeout: 20 } } } as CloudflareTunnelConfig,
    secondTunnel: { version: 1, config: { ingress: [{ service: 'http_status:404' }] } } as CloudflareTunnelConfig,
    access: { id: 'existing-access', name: row.name, type: 'self_hosted', domain: oldHost,
      destinations: [{ type: 'public', uri: oldHost }], policies: [{ id: 'staff-policy' }],
    } as CloudflareAccessApplication,
    writes: [] as string[],
    failDelete: false,
    failSave: false,
  };
  const db = { application: {
    findUnique: async ({ where }: { where: { id?: string; accessAppId?: string } }) => {
      if (where.id === state.row.id || where.accessAppId === state.row.accessAppId) return structuredClone(state.row);
      return null;
    },
    findUniqueOrThrow: async () => structuredClone(state.row),
    findMany: async () => [],
    updateMany: async ({ data }: { data: Partial<Application> }) => {
      if (state.failSave) {
        state.failSave = false;
        throw new Error('SQLite write failed');
      }
      state.row = { ...state.row, ...data, updatedAt: new Date(changedAt.getTime() + 1) };
      state.writes.push('sqlite');
      return { count: 1 };
    },
  } } as unknown as PrismaService;
  const cloudflare = {
    getZones: async (accountOnly: boolean) => {
      assert.equal(accountOnly, true);
      return response([{ id: 'zone', name: 'example.test' }]);
    },
    getDnsRecords: async (_zone: string, host: string) => response(state.records.filter(record => record.name === host)),
    getTunnelConfig: async (id: string) => response(id === 'tunnel-a' ? state.tunnel : state.secondTunnel),
    updateTunnelConfig: async (id: string, config: CloudflareTunnelConfig['config']) => {
      state.writes.push('ingress');
      const key = id === 'tunnel-a' ? 'tunnel' : 'secondTunnel';
      state[key] = { ...state[key], version: state[key].version + 1, config: structuredClone(config) };
      return response(state[key]);
    },
    getPrivateNetworks: async () => response([{ tunnel_id: 'tunnel-a', network: '192.168.1.0/24' }]),
    getAccessApp: async () => response(state.access),
    updateAccessApp: async (id: string, access: CloudflareAccessApplication) => {
      state.writes.push('access');
      state.access = { ...structuredClone(access), id };
      return response(state.access);
    },
    createDnsRecord: async (_zone: string, record: CloudflareDNSRecord) => {
      state.writes.push('create-dns');
      const created = { ...dnsRecord(record.name === oldHost ? 'restored-dns' : 'new-dns', record.name), ...record };
      state.records.push(created);
      return response(created);
    },
    updateDnsRecord: async (_zone: string, id: string, data: Partial<CloudflareDNSRecord>) => {
      state.writes.push('update-dns');
      const current = state.records.findIndex(record => record.id === id);
      state.records[current] = { ...state.records[current], ...data };
      return response(state.records[current]);
    },
    deleteDnsRecord: async (_zone: string, id: string) => {
      if (id === 'original-dns' && state.failDelete) throw new Error('Cloudflare DNS failure');
      state.writes.push('delete-dns');
      state.records = state.records.filter(record => record.id !== id);
      return response({ id });
    },
  } as unknown as CloudflareService;
  return { state, cloudflare, service: new ApplicationEditService(db, cloudflare) };
}

function status(code: number, message: RegExp) {
  return (error: unknown) => error instanceof HttpException && error.getStatus() === code && message.test(error.message);
}

test('renames a protected hostname, keeps both application identities, and leaves unrelated ingress in place', async () => {
  const { service, state } = fixture();
  const original = structuredClone(state.tunnel.config);
  const result = await service.update(state.row.id, edit);
  assert.equal(result.id, 'local-id');
  assert.equal(result.accessAppId, 'existing-access');
  assert.deepEqual(JSON.parse(result.publicUrl!), [newHost]);
  assert.deepEqual(JSON.parse(result.dnsRecordId!), ['new-dns']);
  assert.deepEqual(state.access.destinations, [{ type: 'public', uri: newHost }]);
  assert.deepEqual(state.access.policies, [{ id: 'staff-policy' }]);
  assert.deepEqual(state.records.map(record => record.name), [newHost]);
  assert.deepEqual(state.tunnel.config.ingress.filter(rule => rule.hostname !== newHost), original.ingress.slice(1));
  assert.deepEqual(state.tunnel.config.originRequest, original.originRequest);
  assert.deepEqual(state.writes, ['ingress', 'access', 'ingress', 'create-dns', 'delete-dns', 'sqlite']);
});

test('changes the origin on an existing route while preserving the CNAME and rule-specific options', async () => {
  const { service, state } = fixture();
  const original = structuredClone(state.tunnel.config.ingress);
  await service.update(state.row.id, { destinationUrl: 'http://origin:8081' });
  assert.deepEqual(state.tunnel.config.ingress, [{ ...original[0], service: 'http://origin:8081' }, ...original.slice(1)]);
  assert.deepEqual(state.writes, ['ingress', 'sqlite']);
});

test('moves a hostname to another tunnel and updates its existing DNS record', async () => {
  const { service, state } = fixture();
  const original = structuredClone(state.tunnel.config.ingress);
  const result = await service.update(state.row.id, { tunnelId: 'tunnel-b', confirmRoutingChange: true });
  assert.equal(result.tunnelId, 'tunnel-b');
  assert.deepEqual(JSON.parse(result.dnsRecordId!), ['original-dns']);
  assert.deepEqual(state.records, [dnsRecord('original-dns', oldHost, 'tunnel-b.cfargotunnel.com')]);
  assert.deepEqual(state.tunnel.config.ingress, original.slice(1));
  assert.deepEqual(state.secondTunnel.config.ingress, [original[0], original[2]]);
  assert.deepEqual(state.writes, ['ingress', 'ingress', 'update-dns', 'sqlite']);
});

test('private IP edits use the tunnel’s existing route and reject an uncovered origin', async () => {
  const { service, state } = fixture();
  state.row = { ...state.row, exposureType: Exposure.WARP, accessAppId: null, publicUrl: null, dnsRecordId: null };
  await assert.rejects(service.update(state.row.id, { destinationUrl: 'http://10.0.0.10:8080' }), status(409, /no private route/));
  assert.deepEqual(state.writes, []);
  const result = await service.update(state.row.id, { destinationUrl: 'http://192.168.1.20:8080' });
  assert.equal(result.destinationUrl, 'http://192.168.1.20:8080');
  assert.deepEqual(state.writes, ['sqlite']);
});

test('blocks stale edits, unconfirmed changes, and DNS owned elsewhere before any writes', async () => {
  const { service, state } = fixture();
  await assert.rejects(service.update(state.row.id, { ...edit, expectedUpdatedAt: 'older' }), status(409, /changed/));
  await assert.rejects(service.update(state.row.id, { ...edit, confirmRoutingChange: false }), status(400, /Confirm/));
  state.records.push(dnsRecord('belongs-elsewhere', newHost, 'another-service.example.test'));
  await assert.rejects(service.update(state.row.id, edit), status(409, /already has a DNS record/));
  assert.deepEqual(state.writes, []);
});

test('blocks protected links with only path-level Access coverage', async () => {
  const { service, state } = fixture();
  state.access.destinations = [{ type: 'public', uri: oldHost + '/admin' }];
  await assert.rejects(service.update(state.row.id, { accessMode: 'link', accessAppId: 'existing-access' }), status(400, /every protected hostname/));
  assert.deepEqual(state.writes, []);
});

test('restores both ingress phases, Access, and newly created DNS if removing old DNS fails', async () => {
  const { service, state } = fixture();
  const before = structuredClone(state);
  state.failDelete = true;
  await assert.rejects(service.update(state.row.id, edit), status(502, /remove the previous DNS/));
  assert.deepEqual(state.row, before.row);
  assert.deepEqual(state.tunnel.config, before.tunnel.config);
  assert.deepEqual(state.records, before.records);
  assert.deepEqual(state.access, before.access);
});

test('repairs the saved DNS reference when a failed local save requires recreating the previous record', async () => {
  const { service, state } = fixture();
  state.failSave = true;
  await assert.rejects(service.update(state.row.id, edit), status(502, /rolled back/));
  assert.deepEqual(state.records.map(record => [record.id, record.name]), [['restored-dns', oldHost]]);
  assert.deepEqual(JSON.parse(state.row.dnsRecordId!), ['restored-dns']);
  assert.deepEqual(JSON.parse(state.row.publicUrl!), [oldHost]);
  assert.equal(state.access.domain, oldHost);
  assert.equal(state.tunnel.config.ingress[0].hostname, oldHost);
});
