import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ApiAccessModule } from './api-access.module';
import { ApplicationsModule } from '../applications/applications.module';
import { UsersModule } from '../users/users.module';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication, CloudflareAccessPolicy, CloudflareDNSRecord, CloudflareResponse, CloudflareTunnel } from '../cloudflare/cloudflare.types';
import { PrismaService } from '../prisma.service';
import { HttpExceptionFilter } from '../shared/filters/http-exception.filter';
import { ApplicationExposureTypeEnum, type Application, type ApplicationAccessOption, type ApplicationPolicyOption, type AuthResponse, type RequestResponse, type SetupStatus, type UpdateAdminProfileResult, type User } from '../shared/types';

const migrationsRoot = join(process.cwd(), 'prisma', 'migrations');
const migrationNames = readdirSync(migrationsRoot, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort();
const migrations = migrationNames.map(name => readFileSync(join(migrationsRoot, name, 'migration.sql'), 'utf8'));
const identityMigration = migrationNames.indexOf('20261129000000_separate_local_admin_and_directory');

function requireResult<T>({ data }: { data: RequestResponse<T> }): T {
  assert.ok(data.result, 'Expected a result in the API response');
  return data.result;
}

@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), ApiAccessModule, ApplicationsModule, UsersModule] })
class AdminTestModule {}

test('identity migration preserves legacy admin credentials and separates an imported membership', () => {
  const db = new Database(':memory:');
  try {
    for (const migration of migrations.slice(0, identityMigration)) db.exec(migration);
    db.exec(`
      INSERT INTO User (id, email, name, role, password, cloudflareId, updatedAt)
      VALUES ('admin-id', 'Admin@Example.Test', 'Admin', 'ADMIN', 'old-hash', 'member-id', CURRENT_TIMESTAMP);
    `);
    db.exec(migrations[identityMigration]);
    const admin = db.prepare('SELECT slot, id, email, password, sessionVersion FROM LocalAdmin').get();
    assert.deepEqual({ ...admin }, { slot: 1, id: 'admin-id', email: 'admin@example.test', password: 'old-hash', sessionVersion: 0 });
    const member = db.prepare('SELECT id, email, cloudflareId FROM User').get();
    assert.ok(member);
    assert.equal(member.email, admin?.email);
    assert.equal(member.cloudflareId, 'member-id');
    assert.notEqual(member.id, admin?.id);
    assert.throws(() => db.exec("INSERT INTO LocalAdmin (slot, id, email, name, updatedAt) VALUES (1, 'other-admin', 'other@example.test', 'Other', CURRENT_TIMESTAMP)"), /UNIQUE constraint failed/);
  } finally {
    db.close();
  }
});

test('the Access identity migration preserves existing local IDs and backfills legacy links', () => {
  const db = new Database(':memory:');
  try {
    const linkMigration = migrationNames.indexOf('20261130000000_separate_application_access_identity');
    assert.ok(linkMigration > 0);
    for (const migration of migrations.slice(0, linkMigration)) db.exec(migration);
    db.exec(`INSERT INTO Application (id, name, destinationType, destinationUrl, exposureType, updatedAt)
      VALUES ('legacy-access', 'Legacy', 'URI', 'http://legacy.example.test', 'PUBLIC', CURRENT_TIMESTAMP)`);
    db.exec(migrations[linkMigration]);
    assert.deepEqual(db.prepare('SELECT id, accessAppId FROM Application').get(), { id: 'legacy-access', accessAppId: 'legacy-access' });
  } finally {
    db.close();
  }
});

test('the presentation migration preserves existing names and deliberately empty logos', () => {
  const db = new Database(':memory:');
  try {
    const presentation = migrationNames.indexOf('20261130010000_preserve_application_presentation');
    assert.ok(presentation > 0);
    for (const migration of migrations.slice(0, presentation)) db.exec(migration);
    db.exec(`INSERT INTO Application (id, name, destinationType, destinationUrl, exposureType, updatedAt)
      VALUES ('legacy', 'Existing name', 'URI', 'http://internal', 'PUBLIC', CURRENT_TIMESTAMP)`);
    db.exec(migrations[presentation]);
    assert.deepEqual(db.prepare('SELECT name, logoUrl, nameManagedLocally, logoManagedLocally FROM Application').get(), {
      name: 'Existing name', logoUrl: null, nameManagedLocally: 1, logoManagedLocally: 1,
    });
  } finally {
    db.close();
  }
});

test('admin credentials, session expiry, and Cloudflare identities work through the API', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cloudgate-admin-test-'));
  const databasePath = join(dir, 'test.db');
  const database = new Database(databasePath);
  try {
    for (const migration of migrations) database.exec(migration);
  } finally {
    database.close();
  }
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const previousJwtSecret = process.env.JWT_SECRET;
  process.env.DATABASE_URL = databasePath;
  const secret = 'test-only-signing-secret';
  process.env.JWT_SECRET = secret;
  const appPromise = NestFactory.create(AdminTestModule, { logger: false, abortOnError: false });
  t.after(async () => {
    try {
      const app = await appPromise.catch(() => undefined);
      await app?.close();
    } finally {
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
      if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = previousJwtSecret;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const app = await appPromise;
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api/v1';
  async function request<T = unknown>(method: string, path: string, body?: unknown, token?: string) {
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() as RequestResponse<T> };
  }
  const original = { email: 'admin@example.test', name: 'Admin', password: 'original-password' };
  assert.deepEqual(requireResult(await request<SetupStatus>('GET', '/setup/status')), { adminExists: false, setupComplete: false });
  assert.equal((await request('GET', '/setup/server')).status, 200);
  assert.equal((await request('GET', '/users')).status, 401);
  const setup = await Promise.all([
    request<AuthResponse>('POST', '/auth/setup', original),
    request<AuthResponse>('POST', '/auth/setup', original),
  ]);
  assert.deepEqual(setup.map(item => item.status).sort(), [201, 409]);
  const successfulSetup = setup.find(item => item.status === 201);
  assert.ok(successfulSetup);
  const initialSession = requireResult(successfulSetup);
  const adminId = initialSession.user.id;
  const token = initialSession.access_token;
  assert.equal(Object.hasOwn(initialSession.user, 'password'), false);
  assert.equal(await app.get(PrismaService).localAdmin.count(), 1);
  assert.equal(requireResult(await request<User>('GET', '/auth/me', undefined, token)).id, adminId);

  await t.test('management requires verified setup while the admin can sign in and finish setup', async (setupTest) => {
    const prisma = app.get(PrismaService);
    const cloudflare = app.get(CloudflareService);
    let verified = false;
    setupTest.mock.method(cloudflare, 'verifyCredentials', async () => {
      const check = { success: verified, message: 'Test verification' };
      return { credentials: check, account: check };
    });
    const createTunnel = setupTest.mock.method(cloudflare, 'createTunnel', async () => {
      throw new Error('Before setup, CloudGate must not call Cloudflare.');
    });

    assert.equal((await request('POST', '/auth/login', original)).status, 200);
    assert.equal((await request('POST', '/setup/complete')).status, 401);
    assert.equal((await request('POST', '/setup/server', { name: 'Test', logoUrl: '' }, token)).status, 201);
    assert.equal((await request('POST', '/setup/smtp', { host: 'smtp.example.test', port: 587, username: 'test', password: 'test-only', encryption: 'TLS' }, token)).status, 201);
    assert.equal((await request('POST', '/setup/cloudflare', {
      email: original.email, accountId: 'a'.repeat(32), globalApiKey: 'test-only', teamName: 'test-team',
    }, token)).status, 201);

    // An old completion marker must still require re-verification.
    await prisma.configuration.create({ data: { name: 'setup_complete', value: '1' } });
    const blocked = await request('GET', '/users', undefined, token);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.success, false);
    assert.match(blocked.data.message || '', /Complete setup/);
    assert.equal((await request('GET', '/applications', undefined, token)).status, 403);
    assert.equal((await request('POST', '/cloudflare/tunnels', { name: 'must-not-create' }, token)).status, 403);
    assert.equal(createTunnel.mock.callCount(), 0);
    assert.equal((await request('GET', '/setup/cloudflare', undefined, token)).status, 403);
    assert.equal((await request('GET', '/setup/smtp', undefined, token)).status, 403);
    assert.equal((await request('POST', '/setup/reset', undefined, token)).status, 403);
    assert.equal((await request('PATCH', '/auth/me', { currentPassword: original.password }, token)).status, 403);

    assert.equal((await request('POST', '/setup/complete', undefined, token)).data.success, false);
    assert.equal((await request('GET', '/users', undefined, token)).status, 403);
    verified = true;
    assert.equal((await request('POST', '/setup/verify', undefined, token)).data.success, true);
    assert.equal((await request('GET', '/users', undefined, token)).status, 403);
    assert.equal((await request('POST', '/setup/complete', undefined, token)).data.success, true);
    assert.deepEqual(requireResult(await request<SetupStatus>('GET', '/setup/status')), { adminExists: true, setupComplete: true });
    assert.equal((await request('GET', '/users', undefined, token)).status, 200);
    assert.equal((await request('GET', '/applications', undefined, token)).status, 200);
    assert.equal((await request('GET', '/setup/cloudflare', undefined, token)).status, 200);
    assert.equal((await request('GET', '/setup/smtp', undefined, token)).status, 200);
    assert.equal((await request('GET', '/users')).status, 401);
  });

  await t.test('local applications save independently and retain optional Access links across imports', async (appTest) => {
    const cloudflare = app.get(CloudflareService);
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result, errors: [], messages: [] });
    const link: CloudflareAccessApplication = { id: 'existing-access', name: 'Existing Access', type: 'bookmark', domain: 'access.example.test' };
    const projection: CloudflareAccessApplication = { id: 'imported-access', name: 'Importable', type: 'bookmark', domain: 'import.example.test' };
    let remote = [link, projection];
    let incomplete = false;
    const getAccess = appTest.mock.method(cloudflare, 'getAccessApp', async (id: string) => reply(remote.find(item => item.id === id)));
    appTest.mock.method(cloudflare, 'getAccessApps', async (page = 1) => ({
      ...reply(incomplete && page > 1 ? [] : remote.slice(page - 1, page)),
      result_info: { page, per_page: 1, total_count: remote.length, total_pages: remote.length, count: 1 },
    }));
    const createPayloads: CloudflareAccessApplication[] = [];
    const publish = appTest.mock.method(cloudflare, 'createAccessApp', async (data: CloudflareAccessApplication) => {
      createPayloads.push(data);
      return reply({ ...data, id: `created-access-${createPayloads.length}` });
    });
    const remotePolicies: CloudflareAccessPolicy[] = [
      { id: 'allow-policy', name: 'Staff Access', decision: 'allow', account_id: 'account', include: [] },
      { id: 'deny-policy', name: 'Archived Access', decision: 'deny', account_id: 'account', include: [] },
    ];
    appTest.mock.method(cloudflare, 'getAccessPolicies', async (page = 1) => ({
      ...reply(remotePolicies.slice(page - 1, page)),
      result_info: { page, per_page: 1, total_count: 2, total_pages: 2, count: 1 },
    }));
    appTest.mock.method(cloudflare, 'getAccessPolicy', async (id: string) => reply(remotePolicies.find(policy => policy.id === id)));
    const configureTunnel = appTest.mock.method(cloudflare, 'getTunnelConfig', async () => { throw new Error('Local apps must not configure a tunnel'); });
    appTest.mock.method(cloudflare, 'getZones', async () => reply([]));
    appTest.mock.method(cloudflare, 'getTunnels', async () => reply([]));
    appTest.mock.method(cloudflare, 'importAccountMembers', async () => 0);

    const draft = { name: 'Local record', exposureType: ApplicationExposureTypeEnum.LOCAL, destinationType: 'URI', destinationUrl: 'tcp://localhost:1234' };
    assert.equal((await request('POST', '/applications', { ...draft, destinationUrl: 'javascript://localhost' }, token)).status, 400);
    const created = await request<Application>('POST', '/applications', { ...draft, tunnelId: 'ignored', publicUrl: ['ignored.example.test'] }, token);
    assert.equal(created.status, 201);
    const unlinked = requireResult(created);
    assert.equal(unlinked.accessAppId, undefined);
    assert.equal(unlinked.tunnelId, undefined);
    assert.deepEqual(unlinked.publicUrl, []);
    assert.equal(getAccess.mock.callCount(), 0);
    const localEditPath = '/applications/' + unlinked.id;
    assert.equal((await request('PUT', localEditPath, { name: 'Renamed' })).status, 401);
    const renamed = requireResult(await request<Application>('PUT', localEditPath, {
      name: 'Renamed', destinationUrl: 'tcp://localhost:4321', expectedUpdatedAt: unlinked.updatedAt,
    }, token));
    assert.equal(renamed.id, unlinked.id);
    assert.equal(renamed.name, 'Renamed');
    assert.equal(renamed.destinationUrl, 'tcp://localhost:4321');
    assert.equal((await request('PUT', localEditPath, { name: 'Stale edit', expectedUpdatedAt: unlinked.updatedAt }, token)).status, 409);
    assert.equal(getAccess.mock.callCount(), 0);

    const options = requireResult(await request<ApplicationAccessOption[]>('GET', '/applications/access-options', undefined, token));
    assert.deepEqual(options.map(option => option.id), [link.id, projection.id]);
    assert.equal((await request('POST', '/applications', { ...draft, accessAppId: 'missing-link' }, token)).status, 400);
    const attached = await request<Application>('POST', '/applications', { ...draft, name: 'My independent metadata', accessAppId: link.id }, token);
    assert.equal(attached.status, 201);
    const attachedApp = requireResult(attached);
    assert.notEqual(attachedApp.id, link.id);
    assert.equal(attachedApp.accessAppId, link.id);
    assert.equal((await request('POST', '/applications', { ...draft, accessAppId: link.id }, token)).status, 409);
    assert.equal(requireResult(await request<Application>('GET', `/applications/${attachedApp.id}`, undefined, token)).accessAppId, link.id);
    assert.deepEqual(requireResult(await request<ApplicationAccessOption[]>('GET', '/applications/access-options', undefined, token)).map(option => [option.id, option.linked]), [[link.id, true], [projection.id, false]]);
    assert.equal(publish.mock.callCount(), 0);
    assert.equal(configureTunnel.mock.callCount(), 0);

    const policies = requireResult(await request<ApplicationPolicyOption[]>('GET', '/applications/policy-options', undefined, token));
    assert.deepEqual(policies.map(policy => policy.id), ['deny-policy', 'allow-policy']);
    const accessDraft = { ...draft, accessDestination: 'http://192.168.1.20:8080', policy: { type: 'RESTRICTED', policyId: 'allow-policy' } };
    assert.equal((await request('POST', '/applications', { ...accessDraft, accessAppId: link.id }, token)).status, 400);
    assert.equal((await request('POST', '/applications', { ...draft, createAccess: true }, token)).status, 400);
    const protectedLocal = requireResult(await request<Application>('POST', '/applications', accessDraft, token));
    assert.equal(protectedLocal.exposureType, ApplicationExposureTypeEnum.LOCAL);
    assert.equal(protectedLocal.accessAppId, 'created-access-1');
    assert.equal(protectedLocal.destinationUrl, draft.destinationUrl);
    assert.deepEqual(createPayloads[0].destinations, [{ type: 'private', cidr: '192.168.1.20/32', port_range: '8080' }]);
    assert.deepEqual(createPayloads[0].policies, [{ id: 'allow-policy' }]);
    assert.equal(configureTunnel.mock.callCount(), 0);

    const accessOnly = requireResult(await request<Application>('POST', '/applications', { ...draft, createAccess: true, accessDestination: 'https://wiki.internal' }, token));
    assert.equal(accessOnly.accessAppId, 'created-access-2');
    assert.deepEqual(createPayloads[1].destinations, [{ type: 'private', hostname: 'wiki.internal', port_range: '443' }]);
    assert.equal(createPayloads[1].policies, undefined);

    const prisma = app.get(PrismaService);
    const removed: string[] = [];
    appTest.mock.method(cloudflare, 'deleteAccessApp', async (id: string) => { removed.push(id); return reply(null); });
    await prisma.$executeRawUnsafe(`CREATE TRIGGER block_test_app BEFORE INSERT ON Application
      WHEN NEW.name = 'App that cannot be saved' BEGIN SELECT RAISE(ABORT, 'Test local save failure'); END`);
    try {
      assert.equal((await request('POST', '/applications', { ...accessDraft, name: 'App that cannot be saved' }, token)).status, 500);
      assert.deepEqual(removed, ['created-access-3']);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER block_test_app');
    }

    assert.equal((await cloudflare.importData()).applications, 1);
    const applications = prisma.application;
    assert.equal((await applications.findUniqueOrThrow({ where: { id: attachedApp.id } })).name, 'My independent metadata');
    const imported = await applications.findUniqueOrThrow({ where: { accessAppId: projection.id } });
    assert.notEqual(imported.id, projection.id);
    incomplete = true;
    await assert.rejects(cloudflare.importData(), /incomplete Access application list/);
    assert.ok(await applications.findUnique({ where: { id: imported.id } }));
    incomplete = false;
    remote = [];
    await cloudflare.importData();
    assert.equal(await applications.findUnique({ where: { id: imported.id } }), null);
    assert.equal((await applications.findUniqueOrThrow({ where: { id: attachedApp.id } })).accessAppId, link.id);
    assert.ok(await applications.findUnique({ where: { id: unlinked.id } }));
    assert.ok(await applications.findUnique({ where: { id: protectedLocal.id } }));

    await appTest.test('Import All groups DNS-backed routes and keeps the record when Access is added or removed', async (importTest) => {
      const origin = 'http://wiki.internal:8080';
      const hosts = ['docs.example.test', 'wiki.example.test'];
      const dnsRecords = [...hosts, 'other.example.test', 'path.example.test', 'unmatched.example.test'].map((name, index) => ({
        id: 'dns-' + index, name, type: 'CNAME',
        content: index === 4 ? 'different-tunnel.cfargotunnel.com' : 'wiki-tunnel.cfargotunnel.com.',
      } as CloudflareDNSRecord));
      const tunnels = [{ id: 'unrelated-tunnel' }, { id: 'wiki-tunnel' }] as CloudflareTunnel[];
      const paged = <T,>(all: T[], page: number, incompletePage = false) => ({
        ...reply(incompletePage ? [] : all.slice(page - 1, page)),
        result_info: { page, per_page: 1, total_count: all.length, total_pages: all.length, count: incompletePage ? 0 : 1 },
      });
      let failDns = false;
      let otherOrigin = 'http://other.internal:8080';
      const getZones = importTest.mock.method(cloudflare, 'getZones', async (accountOnly: boolean) => {
        assert.equal(accountOnly, true);
        return reply([{ id: 'example-zone' }]);
      });
      importTest.mock.method(cloudflare, 'getTunnels', async (page: number) => paged(tunnels, page));
      const dns = importTest.mock.method(cloudflare, 'getDnsRecords', async (_zone: string, _name: string, page: number) =>
        paged(dnsRecords, page, failDns && page === 2));
      const getConfig = importTest.mock.method(cloudflare, 'getTunnelConfig', async (id: string) => {
        assert.equal(id, 'wiki-tunnel');
        return reply({ config: { ingress: [
          ...hosts.map(hostname => ({ hostname, service: origin })),
          { hostname: 'other.example.test', service: otherOrigin },
          { hostname: 'path.example.test', path: '/api', service: origin },
          { hostname: 'unmatched.example.test', service: origin },
          { hostname: 'no-dns.example.test', service: origin },
          { service: 'http_status:404' },
        ] } });
      });

      const importResult = await request<{ result: { users: number; applications: number } }>('POST', '/cloudflare/import', undefined, token);
      assert.equal(importResult.status, 201);
      assert.equal(requireResult(importResult).result.applications, 2);
      assert.equal(dns.mock.callCount(), dnsRecords.length);
      assert.equal(getConfig.mock.callCount(), 1);
      assert.equal(getZones.mock.callCount(), 1);
      const row = await applications.findFirstOrThrow({ where: { destinationUrl: origin } });
      assert.equal(row.name, origin);
      assert.equal(row.exposureType, ApplicationExposureTypeEnum.PUBLIC);
      assert.equal(row.accessAppId, null);
      assert.deepEqual(JSON.parse(row.publicUrl!), hosts.map(host => 'https://' + host));
      assert.deepEqual(JSON.parse(row.dnsRecordId!), ['dns-0', 'dns-1']);
      assert.deepEqual(JSON.parse(row.tunnelId!), ['wiki-tunnel']);
      assert.equal(await applications.count({ where: { destinationUrl: origin } }), 1);

      remote = [{ id: 'named-wiki', name: 'Company Wiki', type: 'self_hosted',
        domain: hosts[0], policies: [{ id: 'allow-policy' }],
      }];
      await cloudflare.importData();
      const linked = await applications.findUniqueOrThrow({ where: { accessAppId: 'named-wiki' } });
      assert.equal(linked.id, row.id);
      assert.equal(linked.name, 'Company Wiki');
      assert.equal(linked.exposureType, ApplicationExposureTypeEnum.PUBLIC);
      assert.deepEqual(JSON.parse(linked.publicUrl!), hosts.map(host => 'https://' + host));
      assert.equal(await applications.count({ where: { destinationUrl: origin } }), 1);

      failDns = true;
      remote = [];
      await assert.rejects(cloudflare.importData(), /incomplete DNS record list/);
      assert.equal((await applications.findUniqueOrThrow({ where: { id: row.id } })).accessAppId, 'named-wiki');
      failDns = false;
      await cloudflare.importData();
      const detached = await applications.findUniqueOrThrow({ where: { id: row.id } });
      assert.equal(detached.accessAppId, null);
      assert.equal(detached.name, origin);
      assert.equal(await applications.count({ where: { destinationUrl: origin } }), 1);

      remote = hosts.map((domain, index) => ({ id: 'access-' + index, name: 'Wiki ' + index,
        type: 'self_hosted', domain, policies: [{ id: 'policy-' + index }],
      }));
      await cloudflare.importData();
      const protectedRows = await applications.findMany({ where: { destinationUrl: origin }, orderBy: { accessAppId: 'asc' } });
      assert.deepEqual(protectedRows.map(app => app.accessAppId), ['access-0', 'access-1']);
      assert.equal(protectedRows[0].id, row.id);
      assert.ok(protectedRows.every(app => app.exposureType === ApplicationExposureTypeEnum.PUBLIC_WITH_ACCESS));
      assert.deepEqual(protectedRows.map(app => JSON.parse(app.publicUrl!)), hosts.map(host => ['https://' + host]));

      const other = await applications.findFirstOrThrow({ where: { destinationUrl: otherOrigin } });
      const editUrl = '/applications/' + other.id;
      const editedName = 'My custom application name';
      assert.equal((await request('PUT', editUrl, { name: editedName }, token)).status, 200);
      const providerLogo = 'https://assets.example.test/provider.png';
      remote.push({ id: 'named-other', name: 'Cloudflare name', type: 'bookmark', domain: 'other.example.test', logo_url: providerLogo });
      await cloudflare.importData();
      const updated = await applications.findUniqueOrThrow({ where: { id: other.id } });
      assert.deepEqual([updated.accessAppId, updated.name, updated.logoUrl], ['named-other', editedName, providerLogo]);
      assert.equal(updated.nameManagedLocally, true);
      assert.equal(updated.logoManagedLocally, false);

      importTest.mock.method(cloudflare, 'updateAccessApp', async (id: string, data: CloudflareAccessApplication) => reply({ ...data, id }));
      const customLogo = 'https://assets.example.test/custom.png';
      assert.equal((await request('PUT', editUrl, { logoUrl: customLogo }, token)).status, 200);
      otherOrigin = 'http://updated.internal:8081';
      await cloudflare.importData();
      const customized = await applications.findUniqueOrThrow({ where: { id: other.id } });
      assert.deepEqual([customized.name, customized.logoUrl, customized.destinationUrl], [editedName, customLogo, otherOrigin]);

      assert.equal((await request('PUT', editUrl, { logoUrl: '' }, token)).status, 200);
      await cloudflare.importData();
      const cleared = await applications.findUniqueOrThrow({ where: { id: other.id } });
      assert.equal(cleared.logoUrl, null);
      assert.equal(cleared.logoManagedLocally, true);
    });
  });
  assert.equal((await request('PATCH', '/auth/me', {})).status, 401);
  assert.equal((await request('PUT', '/users/' + adminId, { email: 'other@example.test' }, token)).status, 404);
  assert.equal((await request('DELETE', '/users/' + adminId, undefined, token)).status, 404);
  assert.equal((await request('POST', '/users', { ...original, role: 'ADMIN' }, token)).status, 400);
  assert.equal((await request('PATCH', '/auth/me', { email: 'next@example.test' }, token)).status, 400);
  assert.equal((await request('PATCH', '/auth/me', { email: 'next@example.test', currentPassword: 'incorrect' }, token)).status, 400);
  assert.equal((await request('PATCH', '/auth/me', { email: 'bad email', currentPassword: original.password }, token)).status, 400);
  assert.equal((await request('PATCH', '/auth/me', { password: 'short', currentPassword: original.password }, token)).status, 400);

  const cloudflare = app.get(CloudflareService);
  let importedEmail = '  ADMIN@example.test  ';
  let includeSecondPage = true;
  let hasPageMetadata = true;
  t.mock.method(cloudflare, 'getAccountMembers', async (page = 1) => ({
    success: true, messages: [], errors: [],
    result: page === 1
      ? [{ id: 'cf-member-id', user: { email: importedEmail, first_name: 'Cloudflare' }, roles: [] }]
      : includeSecondPage ? [{ id: 'cf-other-id', user: { email: 'other@example.test' }, roles: [] }] : [],
    result_info: hasPageMetadata ? { page, total_count: 2, per_page: 1 } : undefined,
  }));
  assert.equal(await cloudflare.importAccountMembers(), 2);
  const firstDirectory = requireResult(await request<User[]>('GET', '/users', undefined, token));
  assert.equal(firstDirectory.length, 2);
  const sameEmailMember = firstDirectory.find(user => user.email === original.email);
  assert.ok(sameEmailMember);
  assert.notEqual(sameEmailMember.id, adminId);
  importedEmail = 'Directory@Example.Test';
  includeSecondPage = false;
  await assert.rejects(cloudflare.importAccountMembers(), /incomplete member list/);
  const unchanged = await app.get(PrismaService).user.findUniqueOrThrow({ where: { cloudflareId: 'cf-member-id' } });
  assert.equal(unchanged.email, original.email);
  hasPageMetadata = false;
  assert.equal(await cloudflare.importAccountMembers(), 1);
  const directory = app.get(PrismaService).user;
  const renamed = await directory.findUniqueOrThrow({ where: { cloudflareId: 'cf-member-id' } });
  assert.equal(renamed.id, sameEmailMember.id);
  assert.equal(renamed.email, 'directory@example.test');
  assert.ok(await directory.findUnique({ where: { cloudflareId: 'cf-other-id' } }));
  assert.equal((await request('DELETE', `/users/${renamed.id}`, undefined, token)).status, 400);
  const protectedAdmin = await directory.create({ data: { name: 'Protected', email: 'protected@example.test', role: 'CLOUDFLARE ADMIN' } });
  assert.equal((await request('GET', `/users/${protectedAdmin.id}/deletion-preview`, undefined, token)).status, 403);
  assert.equal((await request('DELETE', `/users/${protectedAdmin.id}`, { confirmation: 'a'.repeat(64) }, token)).status, 403);
  assert.equal((await request('POST', '/auth/login', { email: importedEmail, password: original.password })).status, 401);
  assert.equal((await request('POST', '/users', { email: importedEmail, name: 'Duplicate', role: 'GUEST' }, token)).status, 409);

  const changedEmail = await request<UpdateAdminProfileResult>('PATCH', '/auth/me', { email: importedEmail, currentPassword: original.password }, token);
  assert.equal(changedEmail.status, 200);
  assert.equal(requireResult(changedEmail).signInRequired, false);
  assert.equal(requireResult(await request<User>('GET', '/auth/me', undefined, token)).email, 'directory@example.test');
  assert.equal((await request('POST', '/auth/login', original)).status, 401);
  const secondSession = await request<AuthResponse>('POST', '/auth/login', { email: importedEmail, password: original.password });
  assert.equal(secondSession.status, 200);

  const changedPassword = await request<UpdateAdminProfileResult>('PATCH', '/auth/me', { password: 'new-password', currentPassword: original.password }, token);
  assert.equal(changedPassword.status, 200);
  assert.equal(requireResult(changedPassword).signInRequired, true);
  for (const revoked of [token, requireResult(secondSession).access_token]) {
    assert.equal((await request('GET', '/auth/me', undefined, revoked)).status, 401);
  }
  assert.equal((await request('POST', '/auth/login', { email: importedEmail, password: original.password })).status, 401);
  const freshSession = await request<AuthResponse>('POST', '/auth/login', { email: importedEmail, password: 'new-password' });
  assert.equal(freshSession.status, 200);
  const freshToken = requireResult(freshSession).access_token;
  const combined = await request<UpdateAdminProfileResult>('PATCH', '/auth/me', {
    email: 'final@example.test', password: 'final-password', currentPassword: 'new-password',
  }, freshToken);
  assert.equal(combined.status, 200);
  assert.equal(requireResult(combined).user.email, 'final@example.test');
  assert.equal((await request('GET', '/users', undefined, freshToken)).status, 401);
  const finalSession = await request<AuthResponse>('POST', '/auth/login', { email: 'final@example.test', password: 'final-password' });
  assert.equal(finalSession.status, 200);

  const jwt = app.get(JwtService, { strict: false });
  const expired = jwt.sign({ sub: adminId, ver: 2, iat: Math.floor(Date.now() / 1000) - 7 * 86400 - 1 }, { secret });
  const legacy = jwt.sign({ sub: adminId }, { secret });
  const directoryToken = jwt.sign({ sub: renamed.id, ver: 2 }, { secret });
  for (const invalid of [expired, legacy, directoryToken]) {
    assert.equal((await request('GET', '/auth/me', undefined, invalid)).status, 401);
  }

  await app.get(PrismaService).configuration.deleteMany({ where: { name: 'setup_complete' } });
  const finalToken = requireResult(finalSession).access_token;
  assert.equal((await request('GET', '/auth/me', undefined, finalToken)).status, 200);
  assert.equal((await request('GET', '/users', undefined, finalToken)).status, 403);
});
