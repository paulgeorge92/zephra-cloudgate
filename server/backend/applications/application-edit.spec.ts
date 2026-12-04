import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadGatewayException, HttpException } from '@nestjs/common';
import type { Application, ApplicationRollback } from '@prisma/client';
import { CloudflareRequestError, type CloudflareService } from '../cloudflare/cloudflare.service';
import { projectApplications, reconcileApplications } from '../cloudflare/application-import';
import type { CloudflareAccessApplication, CloudflareAccessPolicy, CloudflareDNSRecord, CloudflareHostnameRoute, CloudflareNetworkRoute, CloudflareResponse, CloudflareTunnelConfig } from '../cloudflare/cloudflare.types';
import type { PrismaService } from '../prisma.service';
import { ApplicationExposureTypeEnum as Exposure } from '../shared/types';
import { DnsService } from '../dns/dns.service';
import { ApplicationEditService } from './application-edit.service';

const oldHost = 'old.example.test';
const newHost = 'new.example.test';
const changedAt = new Date('2026-11-30T00:00:00.000Z');
const edit = { publicUrl: [newHost], confirmRoutingChange: true, expectedUpdatedAt: changedAt.toISOString() };

function response<T>(result: T): CloudflareResponse<T> {
  return { success: true, result: structuredClone(result), errors: [], messages: [] };
}

function dnsRecord(id: string, name: string, content = 'tunnel-a.cfargotunnel.com'): CloudflareDNSRecord {
  return { id, name, content, type: 'CNAME', proxied: true, ttl: 1, settings: {}, tags: [], created_on: '', modified_on: '',
    ...(id === 'original-dns' && { comment: 'CloudGate application local-id' }) };
}

function fixture() {
  const row = {
    id: 'local-id', name: 'App', logoUrl: null, nameManagedLocally: true, logoManagedLocally: true,
    destinationType: 'URI', destinationUrl: 'http://origin:8080',
    exposureType: Exposure.PUBLIC_WITH_ACCESS, accessAppId: 'existing-access', tunnelId: 'tunnel-a',
    publicUrl: JSON.stringify([oldHost]), sharedPublicHostnames: null, dnsRecordId: 'original-dns', createdAt: changedAt, updatedAt: changedAt,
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
    createdAccess: undefined as CloudflareAccessApplication | undefined,
    ipRoutes: new Map<string, CloudflareNetworkRoute>([
      ['192.168.1.20', { id: 'existing-subnet', tunnel_id: 'tunnel-a', network: '192.168.1.0/24', created_at: '' }],
      ['10.0.0.10', { id: 'another-subnet', tunnel_id: 'tunnel-b', network: '10.0.0.0/24', created_at: '' }],
    ]),
    hostnameRoutes: [] as CloudflareHostnameRoute[],
    dnsZones: [] as string[],
    others: [] as Application[],
    claimAtSave: undefined as Application | undefined,
    writes: [] as string[],
    failDelete: false,
    failSave: false,
    rollback: null as ApplicationRollback | null,
    accountId: 'account',
  };
  const db = { $transaction: async (action: (client: PrismaService) => Promise<unknown>) => {
    if (state.claimAtSave) state.others.push(state.claimAtSave);
    return action(db);
  }, applicationRollback: {
    findUnique: async ({ where }: { where: { slot?: number; id?: string } }) =>
      structuredClone(where.id && where.id !== state.rollback?.id ? null : state.rollback),
    create: async ({ data }: { data: Partial<ApplicationRollback> }) => {
      assert.equal(state.rollback, null);
      state.rollback = { slot: 1, failure: null, applicationId: null, ...data } as ApplicationRollback;
      return structuredClone(state.rollback);
    },
    update: async ({ data }: { data: Partial<ApplicationRollback> }) => {
      assert.ok(state.rollback);
      state.rollback = { ...state.rollback, ...data };
      return structuredClone(state.rollback);
    },
    delete: async () => { state.rollback = null; },
  }, application: {
    findUnique: async ({ where }: { where: { id?: string; accessAppId?: string } }) => {
      if (where.id === state.row.id || where.accessAppId === state.row.accessAppId) return structuredClone(state.row);
      return null;
    },
    findUniqueOrThrow: async () => structuredClone(state.row),
    findMany: async () => structuredClone(state.others),
    create: async ({ data }: { data: Application }) => {
      if (state.failSave) throw new Error('SQLite write failed');
      state.writes.push('sqlite-create');
      return structuredClone(data);
    },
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
    getConfiguredAccountId: async () => state.accountId,
    getZones: async (accountOnly: boolean) => {
      assert.equal(accountOnly, true);
      return response([{ id: 'zone', name: 'example.test' }, { id: 'second-zone', name: 'another.test' }]);
    },
    getDnsRecords: async (_zone: string, host: string) => response(state.records.filter(record => record.name === host)),
    getTunnelConfig: async (id: string) => response(id === 'tunnel-a' ? state.tunnel : state.secondTunnel),
    updateTunnelConfig: async (id: string, config: CloudflareTunnelConfig['config']) => {
      state.writes.push('ingress');
      const key = id === 'tunnel-a' ? 'tunnel' : 'secondTunnel';
      state[key] = { ...state[key], version: state[key].version + 1, config: structuredClone(config) };
      return response(state[key]);
    },
    getTunnel: async (id: string) => response({ id, deleted_at: null }),
    getPrivateNetworkByIp: async (address: string) => structuredClone(state.ipRoutes.get(address) ?? null),
    getAllPrivateNetworks: async () => structuredClone([...state.ipRoutes.values()]),
    getDefaultPrivateNetworkId: async () => 'default-network',
    getAllAccessIdentityProviders: async () => [
      { id: 'pin', name: 'One-time PIN', type: 'onetimepin' },
      { id: 'google', name: 'Google', type: 'google' },
    ],
    createPrivateNetwork: async (network: string, tunnel_id: string) => {
      state.writes.push('create-ip-route');
      const route = { id: 'new-ip-route', network, tunnel_id, created_at: '' };
      state.ipRoutes.set(network.split('/')[0], route);
      return response(route);
    },
    deletePrivateNetwork: async (id: string) => {
      state.writes.push('delete-ip-route');
      for (const [address, route] of state.ipRoutes) if (route.id === id) state.ipRoutes.delete(address);
      return response(null);
    },
    getAllPrivateHostnameRoutes: async () => structuredClone(state.hostnameRoutes),
    createPrivateHostnameRoute: async (hostname: string, tunnel_id: string) => {
      state.writes.push('create-hostname-route');
      const route = { id: 'new-hostname-route', hostname, tunnel_id };
      state.hostnameRoutes.push(route);
      return response(route);
    },
    deletePrivateHostnameRoute: async (id: string) => {
      state.writes.push('delete-hostname-route');
      state.hostnameRoutes = state.hostnameRoutes.filter(route => route.id !== id);
      return response(null);
    },
    getAccessApp: async (id: string) => {
      if (id === 'new-access') {
        state.writes.push('verify-access');
        return response(state.createdAccess);
      }
      return response(state.access);
    },
    getAccessPolicy: async (id: string) => response({ id, name: id, decision: 'allow' }),
    getAccessApplicationPolicies: async (id: string) => {
      const app = id === 'new-access' ? state.createdAccess : state.access;
      return structuredClone((app?.policies ?? []).map((policy, index) => 'include' in policy
        ? { ...policy, id: policy.id || 'inline-' + index, reusable: (policy as CloudflareAccessPolicy).reusable ?? false }
        : { ...policy, name: policy.id, decision: 'allow', include: [{ everyone: {} }], account_id: '', reusable: true }));
    },
    getAllAccessApps: async () => [state.access, ...(state.createdAccess ? [state.createdAccess] : [])].filter(Boolean).map(app => structuredClone(app)),
    getAllZoneAccessApps: async () => [],
    createAccessApp: async (access: CloudflareAccessApplication) => {
      state.writes.push('create-access');
      state.createdAccess = { ...structuredClone(access), id: 'new-access' };
      return response(state.createdAccess);
    },
    deleteAccessApp: async () => {
      state.writes.push('delete-access');
      state.createdAccess = undefined;
      return response(null);
    },
    updateAccessApp: async (id: string, access: CloudflareAccessApplication) => {
      state.writes.push('access');
      state.access = { ...structuredClone(access), id };
      return response(state.access);
    },
    createDnsRecord: async (zone: string, record: CloudflareDNSRecord) => {
      state.writes.push('create-dns');
      state.dnsZones.push(zone);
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
  return { state, cloudflare, db, service: new ApplicationEditService(db, cloudflare) };
}

function writeDifferentAccess(cloudflare: CloudflareService, state: ReturnType<typeof fixture>['state'],
  change: (app: CloudflareAccessApplication) => CloudflareAccessApplication) {
  const create = cloudflare.createAccessApp.bind(cloudflare);
  return async (...args: Parameters<typeof create>) => {
    const result = await create(...args);
    state.createdAccess = change(result.result);
    return response(state.createdAccess);
  };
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

test('private IP edits reuse an effective route and reject a route on another tunnel', async () => {
  const { service, state } = fixture();
  state.row = { ...state.row, exposureType: Exposure.WARP, accessAppId: null, publicUrl: null, dnsRecordId: null };
  await assert.rejects(service.update(state.row.id, { destinationUrl: 'http://10.0.0.10:8080' }), status(409, /uses another tunnel/));
  assert.deepEqual(state.writes, []);
  const result = await service.update(state.row.id, { destinationUrl: 'http://192.168.1.20:8080' });
  assert.equal(result.destinationUrl, 'http://192.168.1.20:8080');
  assert.deepEqual(state.writes, ['sqlite']);
});

function warpDraft(destinationUrl: string, policy?: { type: 'RESTRICTED'; policyId: string }) {
  return { name: 'Private application', destinationType: 'URI' as const, destinationUrl,
    exposureType: Exposure.WARP, tunnelId: 'tunnel-a', policy };
}

test('publishes IPv4 and IPv6 WARP routes for single addresses without creating Access for route-only deployment', async t => {
  for (const [destination, host, cidr] of [
    ['http://192.168.10.2:8080', '192.168.10.2', '192.168.10.2/32'],
    ['https://[fd00:1:0:0:0:0:0:5]', 'fd00:1::5', 'fd00:1::5/128'],
  ]) {
    await t.test(cidr, async () => {
      const { service, state } = fixture();
      const result = await service.createPublished(warpDraft(destination));
      assert.equal(state.ipRoutes.get(host)?.network, cidr);
      assert.equal(result.accessAppId, null);
      assert.equal(result.tunnelId, 'tunnel-a');
      assert.deepEqual(state.writes, ['create-ip-route', 'sqlite-create']);
    });
  }
});

test('uses a private hostname route and verifies its exact-port Access policy before publishing', async () => {
  const { service, state } = fixture();
  await service.createPublished(warpDraft('http://Wiki.Internal:8080', { type: 'RESTRICTED', policyId: 'staff-policy' }));
  assert.deepEqual(state.hostnameRoutes, [{ id: 'new-hostname-route', hostname: 'wiki.internal', tunnel_id: 'tunnel-a' }]);
  assert.deepEqual(state.createdAccess?.destinations, [{ type: 'private', hostname: 'wiki.internal', port_range: '8080' }]);
  assert.deepEqual(state.createdAccess?.policies, [{ id: 'staff-policy' }]);
  assert.deepEqual(state.writes, ['create-access', 'verify-access', 'create-hostname-route', 'sqlite-create']);
});

test('scopes protected IP Access to the default virtual network and reuses the covering subnet', async () => {
  const { service, state } = fixture();
  await service.createPublished(warpDraft('https://192.168.1.20', { type: 'RESTRICTED', policyId: 'staff-policy' }));
  assert.deepEqual(state.createdAccess?.destinations, [{
    type: 'private', cidr: '192.168.1.20/32', port_range: '443', vnet_id: 'default-network',
  }]);
  assert.deepEqual(state.writes, ['create-access', 'verify-access', 'sqlite-create']);
});

test('checks the transport and virtual network scope before publishing a protected WARP route', async t => {
  for (const destination of [
    { type: 'private', cidr: '192.168.10.2/32', port_range: '443', vnet_id: 'default-network', l4_protocol: 'udp' },
    { type: 'private', cidr: '192.168.10.2/32', port_range: '443' },
  ]) {
    const { service, state, cloudflare } = fixture();
    t.mock.method(cloudflare, 'createAccessApp', writeDifferentAccess(cloudflare, state,
      app => ({ ...app, destinations: [destination] as CloudflareAccessApplication['destinations'] })));
    await assert.rejects(service.createPublished(warpDraft('https://192.168.10.2', { type: 'RESTRICTED', policyId: 'staff-policy' })),
      status(502, /did not confirm the required policy and private destination/));
    assert.deepEqual(state.writes, ['create-access', 'verify-access', 'verify-access', 'delete-access']);
  }
});

test('rejects a hostname route on another tunnel and a stale WARP Access policy before writes', async t => {
  const { service, state, cloudflare } = fixture();
  state.hostnameRoutes.push({ id: 'external', hostname: 'wiki.internal', tunnel_id: 'tunnel-b' });
  await assert.rejects(service.createPublished(warpDraft('http://wiki.internal')), status(409, /uses another tunnel/));
  t.mock.method(cloudflare, 'getAccessPolicy', async () => { throw new CloudflareRequestError('Missing', 404); });
  await assert.rejects(service.createPublished(warpDraft('http://other.internal', { type: 'RESTRICTED', policyId: 'missing' })),
    status(400, /no longer exists/));
  assert.deepEqual(state.writes, []);
});

test('provisions a changed WARP origin while preserving previous private Access coverage', async () => {
  const { service, state } = fixture();
  state.row = { ...state.row, exposureType: Exposure.WARP, publicUrl: null, dnsRecordId: null, destinationUrl: 'https://192.168.1.20' };
  state.access = { ...state.access, domain: undefined, destinations: [{ type: 'private', cidr: '192.168.1.20/32', port_range: '443' }] };
  const result = await service.update(state.row.id, { destinationUrl: 'https://wiki.internal' });
  assert.equal(result.id, state.row.id);
  assert.equal(result.accessAppId, 'existing-access');
  assert.deepEqual(state.access.destinations, [
    { type: 'private', cidr: '192.168.1.20/32', port_range: '443' },
    { type: 'private', hostname: 'wiki.internal', port_range: '443' },
  ]);
  assert.ok(state.ipRoutes.has('192.168.1.20'));
  assert.deepEqual(state.writes, ['access', 'create-hostname-route', 'sqlite']);
});

test('rolls back the new WARP route and Access app if the local save fails', async () => {
  const { service, state } = fixture();
  state.failSave = true;
  await assert.rejects(service.createPublished(warpDraft('http://wiki.internal:8080', { type: 'RESTRICTED', policyId: 'staff-policy' })),
    status(502, /rolled back/));
  assert.deepEqual(state.hostnameRoutes, []);
  assert.equal(state.createdAccess, undefined);
  assert.deepEqual(state.writes, ['create-access', 'verify-access', 'create-hostname-route', 'delete-hostname-route', 'verify-access', 'delete-access']);
});

test('keeps protection when Cloudflare might have created a WARP route without returning its ID', async t => {
  const { service, state, cloudflare } = fixture();
  t.mock.method(cloudflare, 'createPrivateHostnameRoute', async (hostname: string, tunnel_id: string) => {
    state.hostnameRoutes.push({ id: 'unconfirmed-route', hostname, tunnel_id });
    throw new Error('Network timeout');
  });
  await assert.rejects(service.createPublished(warpDraft('https://wiki.internal', { type: 'RESTRICTED', policyId: 'staff-policy' })),
    status(502, /could not be restored/));
  assert.ok(state.createdAccess);
  assert.deepEqual(state.writes, ['create-access', 'verify-access']);
});

test('Import All preserves the configured WARP origin, tunnel, and route-only application', () => {
  const { state } = fixture();
  const configured = { ...state.row, exposureType: Exposure.WARP, destinationUrl: 'http://wiki.internal:8080', publicUrl: null };
  const routeOnly = { ...configured, id: 'route-only', accessAppId: null, destinationUrl: 'https://192.168.1.20' };
  const projected = projectApplications([{ id: 'existing-access', name: 'Private app', type: 'self_hosted',
    destinations: [{ type: 'private', hostname: 'wiki.internal', port_range: '8080' }],
  }], [], new Set(), new Set());
  const result = reconcileApplications(projected, [configured, routeOnly], new Set(['existing-access']));
  assert.deepEqual(result.removed, []);
  assert.equal(result.writes.length, 1);
  assert.equal(result.writes[0].id, configured.id);
  assert.equal(result.writes[0].data.destinationUrl, configured.destinationUrl);
  assert.equal(result.writes[0].data.tunnelId, configured.tunnelId);
});

test('blocks stale edits, unconfirmed changes, and DNS owned elsewhere before any writes', async () => {
  const { service, state } = fixture();
  await assert.rejects(service.update(state.row.id, { ...edit, expectedUpdatedAt: 'older' }), status(409, /changed/));
  await assert.rejects(service.update(state.row.id, { ...edit, confirmRoutingChange: false }), status(400, /Confirm/));
  state.records.push(dnsRecord('belongs-elsewhere', newHost, 'another-service.example.test'));
  await assert.rejects(service.update(state.row.id, edit), status(409, /already in use/));
  assert.deepEqual(state.writes, []);
});

test('looks up DNS ownership using the live record, saved IDs, and other app links', async () => {
  const { service, state, db, cloudflare } = fixture();
  const dns = new DnsService(db, cloudflare, service);
  const second = 'docs.another.test';
  const unavailable = 'unknown.example.test';
  state.row.publicUrl = JSON.stringify([`https://${oldHost}/`, second, unavailable]);
  state.records.push(dnsRecord('shared-dns', second));
  state.others.push({ ...state.row, id: 'borrower', publicUrl: null, dnsRecordId: 'shared-dns' });
  assert.deepEqual(await dns.lookup(state.row.id), {
    applicationId: state.row.id, updatedAt: changedAt.toISOString(), records: [
      { hostname: oldHost, ownership: 'OWNED', zoneId: 'zone', zoneName: 'example.test', recordId: 'original-dns', target: 'tunnel-a.cfargotunnel.com' },
      { hostname: second, ownership: 'SHARED', zoneId: 'second-zone', zoneName: 'another.test', recordId: 'shared-dns',
        target: 'tunnel-a.cfargotunnel.com', sharedWith: [{ id: 'borrower', name: 'App' }] },
      { hostname: unavailable, ownership: 'UNVERIFIED', zoneId: 'zone', zoneName: 'example.test', reason: 'No record matches this hostname.' },
    ],
  });
  state.records[0].comment = 'Managed externally';
  assert.equal((await dns.lookup(state.row.id)).records[0].ownership, 'UNVERIFIED');
  state.records[0].content = 'tunnel-b.cfargotunnel.com';
  assert.match((await dns.lookup(state.row.id)).records[0].reason!, /does not point to a tunnel/);
});

test('creates and removes a protected hostname through the app DNS service', async () => {
  const { service, state, db, cloudflare } = fixture();
  const dns = new DnsService(db, cloudflare, service);
  const revision = { applicationId: state.row.id, expectedUpdatedAt: changedAt.toISOString() };
  const target = { name: newHost, zoneId: 'zone', tunnelId: 'tunnel-a' };
  await assert.rejects(dns.create({ ...revision, ...target, zoneId: 'second-zone' }), status(409, /selected zone/));
  assert.deepEqual(state.writes, []);
  const saved = await dns.create({ ...revision, ...target });
  assert.deepEqual(state.access.destinations, [{ type: 'public', uri: oldHost }, { type: 'public', uri: newHost }]);
  assert.ok(state.tunnel.config.ingress.some(rule => rule.hostname === newHost));
  assert.deepEqual(JSON.parse(state.row.dnsRecordId!), ['original-dns', 'new-dns']);
  const source = { zoneId: 'zone', name: newHost, recordId: 'new-dns' };
  await assert.rejects(dns.delete({ ...revision, ...source, confirmRoutingChange: true }), status(409, /application changed/));
  await dns.delete({ ...revision, ...source, expectedUpdatedAt: saved.updatedAt, confirmRoutingChange: true });
  assert.deepEqual(state.access.destinations, [{ type: 'public', uri: oldHost }]);
  assert.deepEqual(state.records.map(record => record.name), [oldHost]);
  assert.deepEqual(JSON.parse(state.row.publicUrl!), [oldHost]);
});

test('rejects stale or shared DNS selections and external records before provider writes', async () => {
  const { service, state, db, cloudflare } = fixture();
  const dns = new DnsService(db, cloudflare, service);
  const move = {
    applicationId: state.row.id, expectedUpdatedAt: changedAt.toISOString(), confirmRoutingChange: true as const,
    source: { zoneId: 'zone', name: oldHost, recordId: 'original-dns' },
    target: { zoneId: 'zone', name: newHost, tunnelId: 'tunnel-a' },
  };
  await assert.rejects(dns.update({ ...move, source: { ...move.source, recordId: 'different' } }), status(409, /selected DNS record/));
  state.others.push({ ...state.row, id: 'borrower', accessAppId: null });
  await assert.rejects(dns.update(move), status(409, /selected DNS record/));
  state.others.length = 0;
  state.records[0].comment = 'Managed externally';
  await assert.rejects(dns.update(move), status(409, /cannot verify ownership/));
  assert.deepEqual(state.writes, []);
});

test('reads back a cross-zone replacement before deleting its original DNS record', async t => {
  const { service, state, db, cloudflare } = fixture();
  const dns = new DnsService(db, cloudflare, service);
  const target = 'docs.another.test';
  const records = cloudflare.getDnsRecords.bind(cloudflare);
  let verified = false;
  t.mock.method(cloudflare, 'getDnsRecords', async (zone: string, host: string) => {
    const result = await records(zone, host);
    if (host === target && result.result.length) {
      assert.equal(zone, 'second-zone');
      assert.equal(state.records[0].id, 'original-dns');
      verified = true;
    }
    return result;
  });
  await dns.update({ applicationId: state.row.id, expectedUpdatedAt: changedAt.toISOString(), confirmRoutingChange: true,
    source: { zoneId: 'zone', name: oldHost, recordId: 'original-dns' },
    target: { zoneId: 'second-zone', name: target, tunnelId: 'tunnel-a' },
  });
  assert.ok(verified);
  assert.deepEqual(state.records.map(record => record.name), [target]);
  assert.deepEqual(state.dnsZones, ['second-zone']);
  assert.equal(state.access.domain, target);
});

test('preserves the original record and rolls back when Cloudflare fails to verify replacement DNS', async t => {
  const { service, state, cloudflare } = fixture();
  const before = structuredClone(state);
  const records = cloudflare.getDnsRecords.bind(cloudflare);
  let failed = false;
  t.mock.method(cloudflare, 'getDnsRecords', async (zone: string, host: string) => {
    if (!failed && host === newHost && state.records.some(record => record.name === newHost)) {
      failed = true;
      throw new Error('Cloudflare DNS read unavailable');
    }
    return records(zone, host);
  });
  await assert.rejects(service.update(state.row.id, edit), status(502, /verify DNS/));
  assert.ok(failed);
  assert.deepEqual(state.records, before.records);
  assert.deepEqual(state.tunnel.config, before.tunnel.config);
  assert.deepEqual(state.access, before.access);
  assert.deepEqual(state.row, before.row);
  assert.equal(state.rollback, null);
});

function sharedDraft(overrides: Partial<Parameters<ApplicationEditService['createPublished']>[0]> = {}) {
  return {
    name: 'Shared reference', exposureType: Exposure.PUBLIC, destinationUrl: 'https://origin:443/',
    destinationType: 'URI' as const, tunnelId: 'tunnel-a', publicUrl: [oldHost], ...overrides,
  };
}

test('creates an app using an unassigned verified hostname without writing to Cloudflare', async () => {
  const { service, state } = fixture();
  state.row.destinationUrl = 'https://origin';
  state.tunnel.config.ingress[0].service = state.row.destinationUrl;
  const created = await service.createPublished(sharedDraft());
  assert.notEqual(created.id, state.row.id);
  assert.deepEqual(JSON.parse(created.sharedPublicHostnames!), [oldHost]);
  assert.deepEqual(JSON.parse(created.dnsRecordId!), ['original-dns']);
  assert.equal(created.accessAppId, null);
  assert.deepEqual(state.writes, ['sqlite-create']);
});

test('rejects assigning another application’s public hostname on create and edit before any writes', async () => {
  const { service, state } = fixture();
  const owner = { ...state.row, id: 'owner', name: 'Existing application', publicUrl: `https://${oldHost.toUpperCase()}./admin` };
  state.others.push(owner);
  const conflict = status(409, /Public hostname .* is already assigned to application "Existing application"/);
  await assert.rejects(service.createPublished(sharedDraft()), conflict);
  state.row.publicUrl = null;
  await assert.rejects(service.update(state.row.id, { publicUrl: [oldHost] }), conflict);
  assert.deepEqual(state.writes, []);
});

test('keeps an existing duplicate editable while preventing new origin conflicts', async () => {
  const { service, state } = fixture();
  state.others.push(
    { ...state.row, id: 'legacy', name: 'Legacy', publicUrl: null },
    { ...state.row, id: 'other', name: 'IPv6 owner', destinationUrl: '2001:0db8:0:0:0:0:0:1:443', publicUrl: null },
  );
  await service.update(state.row.id, { name: 'Renamed' });
  const savedWrites = [...state.writes];
  assert.equal(state.row.name, 'Renamed');
  await assert.rejects(service.update(state.row.id, { destinationUrl: 'https://[2001:db8::1]/path' }),
    status(409, /Origin \[2001:db8::1\]:443 is already assigned to application "IPv6 owner"/));
  assert.deepEqual(state.writes, savedWrites);
});

test('blocks a new public app when its IP and port belong to a local app', async () => {
  const { service, state } = fixture();
  state.others.push({ ...state.row, id: 'local', name: 'Private dashboard', publicUrl: null,
    exposureType: Exposure.LOCAL, destinationUrl: 'https://192.168.1.10/dashboard' });
  await assert.rejects(service.createPublished(sharedDraft({ destinationUrl: 'tcp://192.168.1.10:443' })),
    status(409, /Origin 192.168.1.10:443 is already assigned to application "Private dashboard"/));
  assert.deepEqual(state.writes, []);
});

test('rolls back provider writes when an origin is claimed after preflight', async () => {
  const { service, state } = fixture();
  const draft = sharedDraft({ publicUrl: ['fresh.example.test'], destinationUrl: 'tcp://new-origin:8443' });
  const originalConfig = structuredClone(state.tunnel.config);
  const originalRecords = structuredClone(state.records);
  state.claimAtSave = { ...state.row, id: 'concurrent', name: 'Imported', destinationUrl: draft.destinationUrl, publicUrl: null };
  await assert.rejects(service.createPublished(draft), status(409, /already assigned to application "Imported"/));
  assert.ok(state.writes.includes('delete-access'));
  assert.ok(!state.writes.includes('sqlite-create'));
  assert.deepEqual(state.tunnel.config, originalConfig);
  assert.deepEqual(state.records, originalRecords);
});

test('can attach and detach an existing hostname from Edit without moving or deleting the route', async () => {
  const { service, state } = fixture();
  state.row = { ...state.row, exposureType: Exposure.LOCAL, publicUrl: null, tunnelId: null, dnsRecordId: null, accessAppId: null };
  const original = structuredClone(state.tunnel.config);
  await service.update(state.row.id, {
    exposureType: Exposure.PUBLIC, tunnelId: 'tunnel-a', publicUrl: [oldHost],
  });
  assert.deepEqual(JSON.parse(state.row.sharedPublicHostnames!), [oldHost]);
  await assert.rejects(service.update(state.row.id, { destinationUrl: 'http://different:8080' }), status(409, /must keep its existing tunnel and origin/));
  await service.update(state.row.id, { exposureType: Exposure.LOCAL, confirmRoutingChange: true });
  assert.equal(state.row.sharedPublicHostnames, null);
  assert.deepEqual(state.tunnel.config, original);
  assert.deepEqual(state.records.map(record => record.id), ['original-dns']);
  assert.deepEqual(state.writes, ['sqlite', 'sqlite']);
});

test('leaves the original route in place when the owning app detaches and another app still uses it', async () => {
  const { service, state } = fixture();
  state.others.push({ ...state.row, id: 'borrower', accessAppId: null, sharedPublicHostnames: JSON.stringify([oldHost]) });
  await service.update(state.row.id, { exposureType: Exposure.LOCAL, confirmRoutingChange: true });
  assert.deepEqual(state.records.map(record => record.id), ['original-dns']);
  assert.equal(state.tunnel.config.ingress[0].hostname, oldHost);
  assert.deepEqual(state.writes, ['sqlite']);
});

test('blocks reusing a hostname when the origin or selected tunnel differs', async () => {
  const { service, state } = fixture();
  await assert.rejects(service.createPublished(sharedDraft({ destinationUrl: 'http://different:8080' })), status(409, /already in use/));
  await assert.rejects(service.createPublished(sharedDraft({ tunnelId: 'tunnel-b', destinationUrl: state.row.destinationUrl })), status(409, /already in use/));
  assert.deepEqual(state.writes, []);
});

test('shares protected routes with their existing policies and declines a different policy', async () => {
  const { service, state } = fixture();
  const draft = sharedDraft({ exposureType: Exposure.PUBLIC_WITH_ACCESS, destinationUrl: state.row.destinationUrl });
  await assert.rejects(service.createPublished({ ...draft, policy: { type: 'RESTRICTED', policyId: 'different' } }),
    status(409, /uses a different Access policy/));
  const created = await service.createPublished({ ...draft, policy: { type: 'RESTRICTED', policyId: 'staff-policy' } });
  assert.equal(created.accessAppId, null);
  assert.deepEqual(state.writes, ['sqlite-create']);
});

test('requires an explicit reusable policy and rejects stale policies before any Cloudflare or SQLite writes', async t => {
  const { service, cloudflare, state } = fixture();
  const draft = sharedDraft({ exposureType: Exposure.PUBLIC_WITH_ACCESS, publicUrl: [newHost] });
  await assert.rejects(service.createPublished(draft), status(400, /Select a reusable Cloudflare Access policy/));
  await assert.rejects(service.createPublished({ ...draft, policy: { type: 'OPEN', policyId: 'staff-policy' } }),
    status(400, /Select a reusable Cloudflare Access policy/));
  const policyLookup = t.mock.method(cloudflare, 'getAccessPolicy', async () => {
    throw new CloudflareRequestError('Policy not found', 404);
  });
  await assert.rejects(service.createPublished({ ...draft, policy: { type: 'RESTRICTED', policyId: 'missing' } }),
    status(400, /policy no longer exists/));
  assert.equal(policyLookup.mock.callCount(), 1);
  assert.deepEqual(state.writes, []);
});

test('verifies one Access app for new protected hostnames in two zones before publishing', async () => {
  const { service, state } = fixture();
  const hosts = [newHost, 'docs.another.test'];
  const created = await service.createPublished(sharedDraft({
    exposureType: Exposure.PUBLIC_WITH_ACCESS, publicUrl: hosts, policy: { type: 'RESTRICTED', policyId: 'staff-policy' },
  }));
  assert.equal(created.accessAppId, 'new-access');
  assert.deepEqual(JSON.parse(created.publicUrl!), hosts);
  assert.deepEqual(state.createdAccess?.destinations, hosts.map(uri => ({ type: 'public', uri })));
  assert.deepEqual(state.createdAccess?.policies, [{ id: 'staff-policy' }]);
  assert.deepEqual(state.dnsZones, ['zone', 'second-zone']);
  assert.deepEqual(state.writes, ['create-access', 'verify-access', 'ingress', 'create-dns', 'create-dns', 'sqlite-create']);
});

test('publishes a Protected app with the selected login method and Instant Auth', async () => {
  const { service, state } = fixture();
  await service.createPublished(sharedDraft({
    publicUrl: [newHost], exposureType: Exposure.PUBLIC_WITH_ACCESS,
    policy: { type: 'RESTRICTED', policyId: 'staff-policy' },
    loginMethods: { mode: 'selected', providerIds: ['pin'], instantAuth: true },
  }));
  assert.deepEqual(state.createdAccess?.allowed_idps, ['pin']);
  assert.equal(state.createdAccess?.auto_redirect_to_identity, true);
  assert.deepEqual(state.writes, ['create-access', 'verify-access', 'verify-access', 'ingress', 'create-dns', 'sqlite-create']);
});

test('rejects empty, stale, and multiple Instant Auth login methods before writing', async () => {
  const { service, state } = fixture();
  const inputs = [
    { mode: 'selected', providerIds: [] },
    { mode: 'selected', providerIds: ['removed-id'] },
    { mode: 'selected', providerIds: ['pin', 'google'], instantAuth: true },
  ] as const;
  for (const input of inputs) {
    await assert.rejects(service.update(state.row.id, { loginMethods: { ...input, providerIds: [...input.providerIds] } }),
      status(400, /login method|Instant Auth/));
  }
  assert.deepEqual(state.writes, []);
});

test('applies all login methods on an existing app and preserves its policy and destinations', async () => {
  const { service, state } = fixture();
  state.access.allowed_idps = ['pin'];
  state.access.auto_redirect_to_identity = true;
  const { destinations, policies } = state.access;
  await service.update(state.row.id, { loginMethods: { mode: 'all' } });
  assert.deepEqual(state.access.allowed_idps, []);
  assert.equal(state.access.auto_redirect_to_identity, false);
  assert.deepEqual(state.access.destinations, destinations);
  assert.deepEqual(state.access.policies, policies);
  assert.deepEqual(state.writes, ['access', 'sqlite']);
});

test('publishes a new protected app with exclusive policies and confirms their order', async () => {
  const { service, state } = fixture();
  await service.createPublished(sharedDraft({
    publicUrl: [newHost], exposureType: Exposure.PUBLIC_WITH_ACCESS,
    policySet: { mode: 'inline', policies: [
      { definition: { name: 'Engineering', decision: 'allow', include: [{ saml: { identity_provider_id: 'saml-idp', attribute_name: 'group', attribute_value: 'Engineering' } }],
        require: [{ device_posture: { integration_uid: 'gateway-check' } }] } },
      { definition: { name: 'Deny', decision: 'deny', include: [{ everyone: {} }] } },
    ] },
  }));
  assert.deepEqual(state.createdAccess?.policies?.map(policy => policy.precedence), [1, 2]);
  assert.deepEqual(state.createdAccess?.policies?.[0] && 'include' in state.createdAccess.policies[0] ? state.createdAccess.policies[0].include : undefined,
    [{ saml: { identity_provider_id: 'saml-idp', attribute_name: 'group', attribute_value: 'Engineering' } }]);
  assert.deepEqual(state.writes, ['create-access', 'verify-access', 'ingress', 'create-dns', 'sqlite-create']);
});

test('reorders reusable attachments, verifies the provider snapshot, and restores order on failed save', async () => {
  const { service, state } = fixture();
  state.access.policies = [{ id: 'staff-policy', precedence: 1 }, { id: 'second-policy', precedence: 2 }];
  const before = structuredClone(state.access);
  const change = { policySet: { mode: 'reusable' as const, policyIds: ['second-policy', 'staff-policy'] } };
  await assert.rejects(service.update(state.row.id, { policySet: { ...change.policySet, revision: 'stale' } }),
    status(409, /attached policies changed/));
  assert.deepEqual(state.writes, []);
  state.failSave = true;
  await assert.rejects(service.update(state.row.id, change), status(502, /rolled back/));
  assert.deepEqual(state.access.policies, before.policies);
  await service.update(state.row.id, change);
  assert.deepEqual(state.access.policies, [{ id: 'second-policy', precedence: 1 }, { id: 'staff-policy', precedence: 2 }]);
});

test('requires confirmation before switching modes and retains unedited inline rules and policy identity', async () => {
  const { service, state } = fixture();
  const inline: CloudflareAccessPolicy = { id: 'inline-keep', account_id: '', name: 'Prior', decision: 'allow', reusable: false,
    precedence: 1, include: [{ login_method: { id: 'provider' } }, { provider_only: { nested: ['value'] } }], purpose_justification_prompt: 'Enter a reason' };
  state.access.policies = [inline];
  await assert.rejects(service.update(state.row.id, { policySet: { mode: 'reusable', policyIds: ['staff-policy'] } }),
    status(400, /Confirm switching the policy type/));
  await assert.rejects(service.update(state.row.id, { policySet: { mode: 'inline', policies: [{
    id: inline.id, definition: { require: [{ device_posture: { integration_uid: '' } }] },
  }] } }), status(400, /Complete Require rule 1/));
  assert.deepEqual(state.writes, []);
  await service.update(state.row.id, { policySet: { mode: 'inline', policies: [{ id: inline.id, definition: { name: 'Renamed' } }] } });
  assert.deepEqual(state.access.policies, [{
    id: inline.id, precedence: 1, decision: 'allow', name: 'Renamed',
    include: inline.include, purpose_justification_prompt: inline.purpose_justification_prompt,
  }]);
  await service.update(state.row.id, { policySet: { mode: 'reusable', policyIds: ['staff-policy'], confirmModeChange: true } });
  assert.deepEqual(state.access.policies, [{ id: 'staff-policy', precedence: 1 }]);
});

test('keeps the reusable association and precedence when the Access app changes for another reason', async () => {
  const { service, state } = fixture();
  state.access.policies = [{
    id: 'staff-policy', account_id: 'configured-account', name: 'Staff policy', decision: 'allow', reusable: true,
    precedence: 4, include: [{ everyone: {} }],
  }];
  await service.update(state.row.id, { name: 'Changed app name' });
  assert.deepEqual(state.access.policies, [{ id: 'staff-policy', account_id: 'configured-account', precedence: 4 }]);
});

test('rolls back protected Access if Cloudflare drops the requested login methods', async t => {
  const { service, state, cloudflare } = fixture();
  t.mock.method(cloudflare, 'createAccessApp', writeDifferentAccess(cloudflare, state, app => ({ ...app, allowed_idps: [] })));
  await assert.rejects(service.createPublished(sharedDraft({
    publicUrl: [newHost], exposureType: Exposure.PUBLIC_WITH_ACCESS,
    policy: { type: 'RESTRICTED', policyId: 'staff-policy' }, loginMethods: { mode: 'selected', providerIds: ['pin'] },
  })), status(502, /did not confirm the selected login methods/));
  assert.deepEqual(state.writes, ['create-access', 'verify-access', 'verify-access', 'delete-access']);
});

test('protects adopted and new hostnames with the selected policy without rewriting the adopted route', async () => {
  const { service, state } = fixture();
  const before = structuredClone(state.tunnel.config.ingress[0]);
  const created = await service.createPublished(sharedDraft({
    exposureType: Exposure.PUBLIC_WITH_ACCESS, destinationUrl: state.row.destinationUrl, publicUrl: [oldHost, newHost],
    policy: { type: 'RESTRICTED', policyId: 'staff-policy' },
  }));
  assert.deepEqual(JSON.parse(created.sharedPublicHostnames!), [oldHost]);
  assert.deepEqual(state.createdAccess?.destinations, [{ type: 'public', uri: newHost }]);
  assert.deepEqual(state.tunnel.config.ingress[0], before);
  assert.deepEqual(state.records[0], dnsRecord('original-dns', oldHost));
});

test('rolls back the new Access app if readback lacks a full destination or the selected policy', async t => {
  for (const missing of ['hostname', 'policy']) {
    await t.test(missing, async subtest => {
      const { service, cloudflare, state } = fixture();
      subtest.mock.method(cloudflare, 'createAccessApp', writeDifferentAccess(cloudflare, state, app => ({
        ...app,
        ...(missing === 'hostname' ? { destinations: [{ type: 'public', uri: newHost + '/admin' }] } : { policies: [{ id: 'other-policy' }] }),
      })));
      await assert.rejects(service.createPublished(sharedDraft({
        exposureType: Exposure.PUBLIC_WITH_ACCESS, publicUrl: [newHost], policy: { type: 'RESTRICTED', policyId: 'staff-policy' },
      })), status(502, /did not confirm Access coverage and the required policy/));
      assert.deepEqual(state.writes, ['create-access', 'verify-access', 'verify-access', 'delete-access']);
      assert.equal(state.createdAccess, undefined);
    });
  }
});

test('rolls back Access, ingress, and DNS when publishing the second protected hostname fails', async t => {
  const { service, cloudflare, state } = fixture();
  const before = structuredClone(state.tunnel.config);
  const createDns = cloudflare.createDnsRecord.bind(cloudflare);
  t.mock.method(cloudflare, 'createDnsRecord', async (zone: string, record: CloudflareDNSRecord) => {
    if (zone === 'second-zone') throw new Error('DNS write failed');
    return createDns(zone, record);
  });
  await assert.rejects(service.createPublished(sharedDraft({
    exposureType: Exposure.PUBLIC_WITH_ACCESS, publicUrl: [newHost, 'docs.another.test'], policy: { type: 'RESTRICTED', policyId: 'staff-policy' },
  })), status(502, /create DNS/));
  assert.deepEqual(state.writes, ['create-access', 'verify-access', 'ingress', 'create-dns', 'delete-dns', 'ingress', 'verify-access', 'delete-access']);
  assert.deepEqual(state.tunnel.config, before);
  assert.deepEqual(state.records, [dnsRecord('original-dns', oldHost)]);
  assert.equal(state.createdAccess, undefined);
});

test('keeps Access coverage if ingress restoration fails and resumes after restart', async t => {
  const { service, cloudflare, state, db } = fixture();
  const original = structuredClone(state.tunnel.config);
  const updateTunnel = cloudflare.updateTunnelConfig.bind(cloudflare);
  let block = true;
  t.mock.method(cloudflare, 'updateTunnelConfig', async (id: string, config: CloudflareTunnelConfig['config']) => {
    if (block && state.writes.includes('ingress')) throw new Error('Ingress rollback failed');
    return updateTunnel(id, config);
  });
  state.failSave = true;
  await assert.rejects(service.createPublished(sharedDraft({
    exposureType: Exposure.PUBLIC_WITH_ACCESS, publicUrl: [newHost], policy: { type: 'RESTRICTED', policyId: 'staff-policy' },
  })), status(502, /Some Cloudflare changes could not be restored/));
  assert.ok(state.tunnel.config.ingress.some(rule => rule.hostname === newHost));
  assert.equal(state.createdAccess?.id, 'new-access');
  assert.ok(!state.writes.includes('delete-access'));
  assert.ok(!state.writes.includes('sqlite-create'));

  const restarted = new ApplicationEditService(db, cloudflare);
  const pending = await restarted.recoveryStatus();
  assert.ok(pending);
  assert.ok(pending.steps.some(step => step.label.startsWith('Remove new DNS') && step.restored));
  assert.match(pending.failure!, /Restore tunnel ingress/);
  state.accountId = 'other-account';
  await assert.rejects(restarted.rollback.retry(pending.id), status(409, /original Cloudflare account/));
  state.accountId = 'account';
  block = false;
  await restarted.rollback.retry(pending.id);
  assert.deepEqual(state.tunnel.config, original);
  assert.equal(state.createdAccess, undefined);
  assert.equal(await restarted.recoveryStatus(), null);
  assert.equal(state.writes.filter(action => action === 'delete-dns').length, 1);
});

test('recovers a timed-out DNS creation using the CloudGate ownership comment', async t => {
  const { service, cloudflare, state } = fixture();
  const create = cloudflare.createDnsRecord.bind(cloudflare);
  t.mock.method(cloudflare, 'createDnsRecord', async (...args: Parameters<typeof create>) => {
    await create(...args);
    throw new Error('Transfer interrupted after Cloudflare wrote the record');
  });
  await assert.rejects(service.createPublished(sharedDraft({ publicUrl: [newHost] })), status(502, /create DNS/));
  assert.deepEqual(state.records, [dnsRecord('original-dns', oldHost)]);
  assert.equal(await service.recoveryStatus(), null);
});

test('recovers a recorded ingress write after the process stops before logging its response', async () => {
  const { db, cloudflare, service, state } = fixture();
  const id = 'tunnel-a';
  const before = structuredClone(state.tunnel.config);
  const after = { ...before, ingress: [{ hostname: newHost, service: state.row.destinationUrl }, ...before.ingress] };
  const abandoned = service.rollback.start(state.row.name, state.row.id);
  await abandoned.record('Restore tunnel ingress', { kind: 'ingress', id, before, after });
  await cloudflare.updateTunnelConfig(id, after);

  const restarted = new ApplicationEditService(db, cloudflare);
  const pending = await restarted.recoveryStatus();
  assert.ok(pending);
  await restarted.rollback.retry(pending.id);
  assert.deepEqual(state.tunnel.config, before);
  assert.equal(await restarted.recoveryStatus(), null);
});

test('rechecks restored ingress before removing Access after an interrupted rollback', async t => {
  const { service, cloudflare, state } = fixture();
  const remove = cloudflare.deleteAccessApp.bind(cloudflare);
  const attempt = t.mock.method(cloudflare, 'deleteAccessApp', async () => { throw new Error('temporary failure'); });
  state.failSave = true;
  await assert.rejects(service.createPublished(sharedDraft({
    publicUrl: [newHost], exposureType: Exposure.PUBLIC_WITH_ACCESS, policy: { type: 'RESTRICTED', policyId: 'staff-policy' },
  })), status(502, /could not be restored/));
  const pending = await service.recoveryStatus();
  assert.ok(pending);
  const restored = state.tunnel.config;
  state.tunnel.config = { ...restored, ingress: [{ hostname: newHost, service: 'http://other' }, ...restored.ingress] };
  await assert.rejects(service.rollback.retry(pending.id), status(502, /could not be restored/));
  assert.equal(attempt.mock.callCount(), 1);
  assert.equal(state.createdAccess?.id, 'new-access');
  assert.match((await service.recoveryStatus())?.failure ?? '', /ingress changed after rollback/);
  state.tunnel.config = restored;
  t.mock.method(cloudflare, 'deleteAccessApp', remove);
  await service.rollback.retry(pending.id);
  assert.equal(await service.recoveryStatus(), null);
});

test('does not delete an Access app with an unconfirmed ID after a lost create response', async t => {
  const { service, cloudflare, state } = fixture();
  const create = cloudflare.createAccessApp.bind(cloudflare);
  t.mock.method(cloudflare, 'createAccessApp', async (...args: Parameters<typeof create>) => {
    await create(...args);
    throw new Error('Response lost');
  });
  await assert.rejects(service.createPublished(sharedDraft({ publicUrl: [newHost] })), status(502, /could not be restored/));
  const pending = await service.recoveryStatus();
  assert.ok(pending);
  assert.match(pending.failure ?? '', /unconfirmed app/);
  assert.equal(state.createdAccess?.id, 'new-access');
  assert.ok(!state.writes.includes('delete-access'));
  state.createdAccess = undefined;
  await service.rollback.retry(pending.id);
  assert.equal(await service.recoveryStatus(), null);
});

test('rollback removes newly published resources while preserving the reused hostname', async () => {
  const { service, state } = fixture();
  const original = structuredClone(state.tunnel.config);
  state.failSave = true;
  await assert.rejects(service.createPublished(sharedDraft({ destinationUrl: state.row.destinationUrl, publicUrl: [oldHost, newHost] })),
    status(502, /rolled back/));
  assert.deepEqual(state.tunnel.config, original);
  assert.deepEqual(state.records.map(record => record.id), ['original-dns']);
  assert.deepEqual(state.writes, ['create-access', 'ingress', 'create-dns', 'delete-dns', 'ingress', 'verify-access', 'delete-access']);
});

test('preserves the Cloudflare Access create failure and leaves publication untouched', async (t) => {
  const { service, cloudflare, state } = fixture();
  t.mock.method(cloudflare, 'createAccessApp', async () => {
    throw new BadGatewayException('Access application creation failed. Cloudflare returned HTTP 400. Cloudflare 10000: Invalid domain.');
  });
  await assert.rejects(service.createPublished(sharedDraft({ publicUrl: [newHost] })),
    status(502, /HTTP 400.*Cloudflare 10000: Invalid domain/));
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
