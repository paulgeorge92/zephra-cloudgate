import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import type { Application } from '@prisma/client';
import { CloudflareRequestError, type CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication, CloudflareAccessPolicy, CloudflareDNSRecord, CloudflareHostnameRoute, CloudflareNetworkRoute, CloudflareTunnelConfig } from '../cloudflare/cloudflare.types';
import type { PrismaService } from '../prisma.service';
import { ApplicationDeleteService } from './application-delete.service';
import type { ApplicationEditService } from './application-edit.service';

const host = 'app.example.test';
const tunnel = 'tunnel-1';

function fixture() {
  const app: Application = {
    id: 'app', name: 'Application', logoUrl: null, accessAppId: 'access', destinationUrl: 'http://origin:8080', destinationType: 'URI',
    tunnelId: tunnel, publicUrl: JSON.stringify([host]), exposureType: 'PUBLIC_WITH_ACCESS', sharedPublicHostnames: null,
    dnsRecordId: 'dns-1', nameManagedLocally: true, logoManagedLocally: true, createdAt: new Date(0), updatedAt: new Date(0),
    managedResources: JSON.stringify([{ kind: 'access', id: 'access' }]), deletionProgress: null,
  };
  let revision = 0;
  const state = {
    rows: [app], writes: [] as string[], markers: new Set<string>(), connections: [] as { id: string }[], failAt: '',
    records: [{ id: 'dns-1', name: host, type: 'CNAME', content: tunnel + '.cfargotunnel.com',
      comment: 'CloudGate application app' }] as CloudflareDNSRecord[],
    access: { id: 'access', type: 'self_hosted', name: 'Protected app', domain: host,
      policies: [{ id: 'inline-1' }] } as CloudflareAccessApplication | null,
    policies: [{ id: 'inline-1', name: 'App-only rule', decision: 'allow', reusable: false,
      include: [{ everyone: {} }] }] as CloudflareAccessPolicy[],
    config: { source: 'cloudflare', config: { ingress: [{ hostname: host, service: app.destinationUrl },
      { service: 'http_status:404' }] } } as CloudflareTunnelConfig,
    ip: [] as CloudflareNetworkRoute[], hostname: [] as CloudflareHostnameRoute[],
  };
  const reply = <T>(result: T) => ({ success: true, result: structuredClone(result), errors: [], messages: [] });
  const write = (name: string, action: () => void) => {
    if (state.failAt === name) throw new Error('Test failure');
    action();
    state.writes.push(name);
    return reply(null);
  };
  const cf = {
    getZones: async () => reply([{ id: 'zone', name: 'example.test' }]),
    getDnsRecords: async (_zone: string, name: string) => reply(state.records.filter(record => record.name === name)),
    getAllDnsRecords: async () => structuredClone(state.records),
    getTunnelConfig: async () => reply(state.config),
    getTunnel: async () => reply({ id: tunnel, name: 'Test tunnel', status: 'down' }),
    getTunnelConnections: async () => reply(state.connections),
    updateTunnelConfig: async (_id: string, config: CloudflareTunnelConfig['config']) =>
      write('ingress', () => { state.config.config = config; }),
    deleteDnsRecord: async (_zone: string, id: string) =>
      write('dns', () => { state.records = state.records.filter(record => record.id !== id); }),
    getAllPrivateNetworks: async () => structuredClone(state.ip),
    getAllPrivateHostnameRoutes: async () => structuredClone(state.hostname),
    deletePrivateNetwork: async (id: string) => write('private-ip', () => { state.ip = state.ip.filter(route => route.id !== id); }),
    deletePrivateHostnameRoute: async (id: string) => write('private-hostname', () => { state.hostname = state.hostname.filter(route => route.id !== id); }),
    getAccessApp: async () => {
      if (!state.access) throw new CloudflareRequestError('Not found', 404);
      return reply(state.access);
    },
    getAccessApplicationPolicies: async () => structuredClone(state.policies),
    deleteAccessApp: async () => write('access', () => { state.access = null; }),
    deleteTunnel: async () => write('tunnel', () => {}),
  } as unknown as CloudflareService;
  const db = {
    application: {
      findMany: async () => structuredClone(state.rows),
      updateMany: async ({ data }: { data: Partial<Application> }) => {
        Object.assign(app, data, { updatedAt: new Date(++revision) });
        return { count: 1 };
      },
      update: async ({ data }: { data: Partial<Application> }) => {
        Object.assign(app, data, { updatedAt: new Date(++revision) });
      },
      delete: async ({ where }: { where: { id: string } }) => {
        state.rows = state.rows.filter(row => row.id !== where.id);
        state.writes.push('local');
      },
    },
    unpublishedTunnelHostname: { upsert: async ({ where }: { where: { hostname: string } }) => state.markers.add(where.hostname) },
    $transaction: async <T>(work: (client: unknown) => Promise<T>) => work(db),
  } as unknown as PrismaService;
  const edit = { withApplicationChange: <T>(run: () => Promise<T>) => run() } as ApplicationEditService;
  return { cf, app, state, service: new ApplicationDeleteService(db, cf, edit) };
}

const errorWith = (status: number, message: RegExp) =>
  (error: unknown) => error instanceof HttpException && error.getStatus() === status && message.test(error.message);

test('removes owned public resources in order and leaves the tunnel unless explicitly requested', async () => {
  const { state, service } = fixture();
  const preview = await service.preview('app');
  assert.deepEqual(preview.remove.map(entry => entry.kind), ['ingress', 'dns', 'access', 'policy']);
  assert.deepEqual(preview.keep.map(entry => entry.kind), ['tunnel']);
  await service.delete('app', { confirmation: preview.confirmation });
  assert.deepEqual(state.writes, ['ingress', 'dns', 'access', 'local']);
  assert.ok(state.markers.has(host));
  assert.equal(state.rows.length, 0);
});

test('pauses after a failed DNS deletion, keeps Access protection, and retries only remaining work', async () => {
  const { app, state, service } = fixture();
  const initial = await service.preview('app');
  state.failAt = 'dns';
  await assert.rejects(service.delete('app', { confirmation: initial.confirmation }), errorWith(502, /Cleanup paused/));
  assert.ok(app.deletionProgress);
  assert.ok(state.access);
  assert.deepEqual(state.writes, ['ingress']);
  const resumed = await service.preview('app');
  assert.deepEqual(resumed.completed.map(entry => entry.kind), ['ingress']);
  assert.deepEqual(resumed.remove.map(entry => entry.kind), ['dns', 'access', 'policy']);
  state.failAt = '';
  await service.delete('app', { confirmation: resumed.confirmation });
  assert.deepEqual(state.writes, ['ingress', 'dns', 'access', 'local']);
  assert.ok(state.markers.has(host));
});

test('rejects stale previews and preserves a hostname used by another app and its Access protection', async () => {
  const { app, state, service } = fixture();
  const before = await service.preview('app');
  state.rows.push({ ...app, id: 'other', accessAppId: null, managedResources: null });
  await assert.rejects(service.delete('app', { confirmation: before.confirmation }), errorWith(409, /cleanup changed/));
  assert.deepEqual(state.writes, []);
  const preview = await service.preview('app');
  assert.deepEqual(preview.remove, []);
  await service.delete('app', { confirmation: preview.confirmation });
  assert.deepEqual(state.writes, ['local']);
  assert.ok(state.access);
  assert.equal(state.rows[0].id, 'other');
});

test('keeps Access when wildcard DNS can still serve the hostname', async () => {
  const { state, service } = fixture();
  state.records.push({ id: 'wildcard', name: '*.example.test', type: 'CNAME', content: 'other.cfargotunnel.com' } as CloudflareDNSRecord);
  const preview = await service.preview('app');
  assert.deepEqual(preview.remove.map(entry => entry.kind), ['ingress', 'dns']);
  assert.ok(preview.keep.some(entry => entry.kind === 'access'));
  await service.delete('app', { confirmation: preview.confirmation });
  assert.ok(state.access);
  assert.deepEqual(state.records.map(record => record.id), ['wildcard']);
});

test('keeps borrowed private subnet routes and Access while the endpoint stays reachable', async () => {
  const { app, state, service } = fixture();
  app.publicUrl = app.dnsRecordId = null;
  app.exposureType = 'WARP';
  app.destinationUrl = 'http://10.1.2.3:8080';
  app.managedResources = JSON.stringify([{ kind: 'access', id: 'access' }, { kind: 'ip', id: 'own', target: '10.1.2.3/32', tunnelId: tunnel }]);
  state.access!.destinations = [{ type: 'private', cidr: '10.1.2.3/32', port_range: '8080' }];
  state.ip = [{ id: 'own', network: '10.1.2.3/32', tunnel_id: tunnel, created_at: '' },
    { id: 'reused', network: '10.1.2.0/24', tunnel_id: tunnel, created_at: '' }];
  const preview = await service.preview('app');
  assert.deepEqual(preview.remove.map(entry => entry.id), ['own']);
  assert.ok(preview.keep.some(entry => entry.id === 'reused'));
  assert.ok(preview.keep.some(entry => entry.id === 'access'));
  await service.delete('app', { confirmation: preview.confirmation });
  assert.deepEqual(state.writes, ['private-ip', 'local']);
  assert.equal(state.ip[0].id, 'reused');
});

test('deletes an owned private hostname route while preserving the reusable policy', async () => {
  const { app, state, service } = fixture();
  app.publicUrl = app.dnsRecordId = null;
  app.exposureType = 'WARP';
  app.destinationUrl = 'https://wiki.internal';
  app.managedResources = JSON.stringify([
    { kind: 'access', id: 'access' }, { kind: 'hostname', id: 'private-host', target: 'wiki.internal', tunnelId: tunnel },
  ]);
  state.access!.destinations = [{ type: 'private', hostname: 'wiki.internal', port_range: '443' }];
  state.access!.policies = [{ id: 'reusable' }];
  state.policies = [{ ...state.policies[0], id: 'reusable', name: 'Shared policy', reusable: true }];
  state.hostname = [{ id: 'private-host', hostname: 'wiki.internal', tunnel_id: tunnel }];
  const preview = await service.preview('app');
  assert.deepEqual(preview.remove.map(entry => entry.id), ['private-host', 'access']);
  assert.ok(preview.keep.some(entry => entry.id === 'reusable'));
  await service.delete('app', { confirmation: preview.confirmation });
  assert.deepEqual(state.writes, ['private-hostname', 'access', 'local']);
});

test('deletes a dedicated tunnel only after route, DNS, Access and connector checks', async () => {
  const { service, state } = fixture();
  state.connections = [{ id: 'connector' }];
  const busy = await service.preview('app', true);
  assert.ok(busy.keep.some(entry => entry.kind === 'tunnel' && /active/.test(entry.reason ?? '')));
  state.connections = [];
  const ready = await service.preview('app', true);
  assert.ok(ready.remove.some(entry => entry.kind === 'tunnel'));
  await service.delete('app', { confirmation: ready.confirmation, deleteDedicatedTunnel: true });
  assert.deepEqual(state.writes, ['ingress', 'dns', 'access', 'tunnel', 'local']);
});
