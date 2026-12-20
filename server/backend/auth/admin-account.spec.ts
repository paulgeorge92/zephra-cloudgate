import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, UploadPartCommand, type S3Client } from '@aws-sdk/client-s3';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ApiAccessModule } from './api-access.module';
import { ApplicationsModule } from '../applications/applications.module';
import { DnsModule } from '../dns/dns.module';
import { UsersModule } from '../users/users.module';
import { TunnelsModule } from '../tunnels/tunnels.module';
import { PoliciesModule } from '../policies/policies.module';
import { ListsModule } from '../lists/lists.module';
import { FirewallModule } from '../firewall/firewall.module';
import { DevicesModule } from '../devices/devices.module';
import { DeviceProfilesModule } from '../device-profiles/device-profiles.module';
import { LogsModule } from '../logs/logs.module';
import { AnalyticsReferenceLabels } from '../analytics/analytics-readiness.controller';
import { DashboardModule } from '../dashboard/dashboard.module';
import { R2Module } from '../r2/r2.module';
import { R2MultipartService } from '../r2/r2-multipart.service';
import { R2_MULTIPART_PART_BYTES } from '../shared/r2-objects';
import { DeviceProfilesService } from '../device-profiles/device-profiles.service';
import type { DeviceDetail, GatewayLogImportStatus } from '../shared/types';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication, CloudflareAccessPolicy, CloudflareDNSRecord, CloudflareGatewayRule, CloudflareResponse, CloudflareTunnel, CloudflareTunnelConfig } from '../cloudflare/cloudflare.types';
import { PrismaService } from '../prisma.service';
import { HttpExceptionFilter } from '../shared/filters/http-exception.filter';
import { ApplicationExposureTypeEnum, type Application, type ApplicationAccessOption, type ApplicationPolicyOption, type AuthResponse, type RequestResponse, type SetupStatus, type UpdateAdminProfileResult, type User } from '../shared/types';
import type { AccessGrantEmailHistory, ApplicationDnsLookup, ApplicationRecovery, CreateReusableList, FirewallPolicy, FirewallPolicyOrderPreview, FirewallVirtualNetwork, ReferencedResourceKind, ResourceDeletionPreview, ReusableList, ReusableListChange, ReusableListChangePreview, TunnelHostnamePreview } from '../shared/types';
import { AccessGrantMailService } from '../mail/access-grant-mail.service';
import { SmtpDeliveryError, SmtpService } from '../mail/smtp.service';
import { TelegramService } from '../notifications/telegram.service';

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

@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), ApiAccessModule, ApplicationsModule, DnsModule, UsersModule, TunnelsModule, PoliciesModule, ListsModule, FirewallModule, DevicesModule, DeviceProfilesModule, LogsModule, R2Module, DashboardModule] })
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
  assert.equal((await request('GET', '/dns/application/unknown')).status, 401);
  assert.equal((await request('PATCH', '/dns', {})).status, 401);
  assert.equal((await request('GET', '/dashboard/weather/locations?q=Kochi')).status, 401);
  assert.equal((await request('PUT', '/dashboard/weather/location', { id: 1273874 })).status, 401);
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
    const telegramDraft = { chatId: '-100123', token: '123456789:example_fixture_token_value' };
    assert.equal((await request('GET', '/notifications/telegram')).status, 401);
    assert.equal((await request('POST', '/notifications/telegram/test', telegramDraft)).status, 401);
    const testTelegram = setupTest.mock.method(app.get(TelegramService), 'test', async () => {});
    assert.equal((await request('POST', '/notifications/telegram/test', telegramDraft, token)).status, 201);
    assert.deepEqual(testTelegram.mock.calls[0].arguments[0], telegramDraft);
    assert.equal((await request('PATCH', '/notifications/telegram', telegramDraft, token)).status, 200);
    assert.deepEqual(requireResult(await request('GET', '/notifications/telegram', undefined, token)), { chatId: '-100123', tokenConfigured: true });
    assert.equal((await request('DELETE', '/notifications/telegram', undefined, token)).status, 200);
    assert.equal((await request('POST', '/setup/server', { name: 'Test', logoUrl: '' }, token)).status, 201);
    assert.equal((await request('POST', '/setup/smtp', { host: 'smtp.example.test', port: 587, username: 'test', sender: 'sender@example.test', password: 'test-only', encryption: 'TLS' }, token)).status, 201);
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
    assert.equal((await request('GET', '/cloudflare/account', undefined, token)).status, 403);
    assert.equal((await request('GET', '/setup/smtp', undefined, token)).status, 403);
    assert.equal((await request('PUT', '/dashboard/weather/location', { id: 1273874 }, token)).status, 403);
    assert.equal((await request('POST', '/setup/reset', undefined, token)).status, 403);
    assert.equal((await request('PATCH', '/auth/me', { currentPassword: original.password }, token)).status, 403);

    assert.equal((await request('POST', '/setup/complete', undefined, token)).data.success, false);
    assert.equal((await request('GET', '/users', undefined, token)).status, 403);
    assert.equal((await request('GET', '/logs/events?category=dns', undefined, token)).status, 403);
    assert.equal((await request('GET', '/logs/insights', undefined, token)).status, 403);
    assert.equal((await request('GET', '/analytics/overview', undefined, token)).status, 403);
    verified = true;
    assert.equal((await request('POST', '/setup/verify', undefined, token)).data.success, true);
    assert.equal((await request('GET', '/users', undefined, token)).status, 403);
    assert.equal((await request('POST', '/setup/complete', undefined, token)).data.success, true);
    assert.deepEqual(requireResult(await request<SetupStatus>('GET', '/setup/status')), { adminExists: true, setupComplete: true });
    assert.equal((await request('GET', '/users', undefined, token)).status, 200);
    assert.equal((await request('GET', '/applications', undefined, token)).status, 200);
    assert.equal((await request('GET', '/setup/cloudflare', undefined, token)).status, 200);
    assert.equal((await request('GET', '/cloudflare/account')).status, 401);
    assert.deepEqual(requireResult(await request('GET', '/cloudflare/account', undefined, token)), { accountId: 'a'.repeat(32) });
    assert.equal((await request('GET', '/setup/smtp', undefined, token)).status, 200);
    assert.deepEqual(requireResult(await request('GET', '/dashboard/weather?lat=1&lon=1', undefined, token)), { status: 'unconfigured' });
    assert.deepEqual(requireResult(await request('GET', '/dashboard/weather/locations?q=Ko', undefined, token)), []);
    assert.equal((await request('PUT', '/dashboard/weather/location', { id: 'bad' }, token)).status, 400);
    assert.equal((await request('GET', '/users')).status, 401);
  });

  await t.test('R2 safeguards mutations, streams exact bytes, and verifies previews and public domains', async fixture => {
    const root = '/r2/test-bucket';
    const providerBuckets = `/client/v4/accounts/${'a'.repeat(32)}/r2/buckets`;
    const providerBucket = providerBuckets + '/test-bucket';
    const providerPath = providerBucket + '/objects';
    const items = new Map<string, { bytes: Buffer; type: string }>();
    const writes: { method: string; path: string }[] = [];
    let missingCursor = false;
    let bucketDeletes = 0;
    let providerConflict = false;
    let customDomains: Array<{ domain: string; enabled: boolean; status: { ownership: string; ssl: string } }> = [];
    const managedDomain = { domain: 'pub-example.r2.dev', enabled: false };
    let customUnavailable = false;
    const provider = createServer(async (incoming, response) => {
      function json(status: number, data: object) {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(data));
      }
      try {
        const url = new URL(incoming.url ?? '', 'http://localhost');
        assert.equal(incoming.headers['x-auth-key'], 'test-only');
        if (incoming.method === 'POST' && url.pathname === providerBuckets) {
          return json(409, { success: false, errors: [{ code: 10073, message: 'The bucket already exists.' }] });
        }
        if (incoming.method === 'DELETE' && url.pathname === providerBucket) {
          bucketDeletes += 1;
          if (providerConflict) return json(409, { success: false, errors: [{ code: 10008, message: 'The bucket is no longer empty.' }] });
          response.writeHead(204);
          return response.end();
        }
        if (url.pathname === providerBucket + '/domains/custom') {
          return customUnavailable ? json(503, { success: false }) : json(200, { success: true, result: { domains: customDomains } });
        }
        if (url.pathname === providerBucket + '/domains/managed') {
          return json(200, { success: true, result: managedDomain });
        }
        assert.ok(url.pathname.startsWith(providerPath));
        if (url.pathname === providerPath && incoming.method === 'GET') {
          const prefix = url.searchParams.get('prefix') ?? '';
          const offset = Number(url.searchParams.get('cursor') ?? 0);
          const keys = [...items.keys()].sort().filter(key => key.startsWith(prefix));
          const key = keys[offset];
          const item = key === undefined ? undefined : items.get(key);
          const more = offset + 1 < keys.length;
          return json(200, {
            success: true,
            result: item ? [{ key, size: item.bytes.length, http_metadata: { contentType: item.type }, custom_metadata: { owner: 'test' } }] : [],
            result_info: { is_truncated: more || missingCursor, cursor: !missingCursor && more ? String(offset + 1) : undefined },
          });
        }
        const key = url.pathname.slice(providerPath.length + 1).split('/').map(decodeURIComponent).join('/');
        if (incoming.method === 'PUT') {
          const chunks: Buffer[] = [];
          for await (const chunk of incoming) chunks.push(chunk);
          const bytes = Buffer.concat(chunks);
          assert.equal(Number(incoming.headers['content-length']), bytes.length);
          writes.push({ method: incoming.method, path: url.pathname });
          items.set(key, { bytes, type: incoming.headers['content-type'] ?? '' });
          if (key === 'zero.bin') return json(200, { success: true, result: {} });
          return json(200, { success: true, result: { key, size: String(bytes.length), uploaded: '2026-12-07T00:00:00Z' } });
        }
        if (!items.has(key)) return json(404, { success: false });
        if (incoming.method === 'DELETE') {
          writes.push({ method: incoming.method, path: url.pathname });
          items.delete(key);
          return json(200, { success: true, result: { key } });
        }
        const item = items.get(key)!;
        response.writeHead(200, { 'Content-Type': item.type, ...(key.endsWith('chunked.txt') ? {} : { 'Content-Length': item.bytes.length }) });
        response.end(item.bytes);
      } catch {
        json(500, { success: false });
      }
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    const address = provider.address();
    assert.ok(address && typeof address === 'object');
    const cloudflare = app.get(CloudflareService);
    const originalBase = Object.getOwnPropertyDescriptor(cloudflare, 'BASE_URL');
    Object.defineProperty(cloudflare, 'BASE_URL', { value: `http://127.0.0.1:${address.port}/client/v4`, configurable: true });
    fixture.after(async () => {
      if (originalBase) Object.defineProperty(cloudflare, 'BASE_URL', originalBase);
      await new Promise<void>((resolve, reject) => provider.close(error => error ? reject(error) : resolve()));
    });

    const marker = 'Project %/';
    const folder = (key: string) => request('POST', root + '/folders', { key }, token);
    const objectPath = (key: string) => root + '/objects/' + encodeURIComponent(key);
    const auth = { Authorization: 'Bearer ' + token };
    const bytes = Buffer.from([0, 0xFF, 0x80, 60, 10]);
    const upload = (key: string, body = bytes) => fetch(base + objectPath(key), { method: 'POST', headers: {
      ...auth, 'Content-Type': 'application/octet-stream', 'X-CloudGate-Object-Content-Type': 'application/json',
    }, body: new Uint8Array(body) });
    const remove = (key: string) => request('DELETE', objectPath(key), undefined, token);

    assert.equal((await request('POST', root + '/folders', { key: marker })).status, 401);
    assert.equal((await fetch(base + objectPath('unauthorized'), { method: 'POST', body: new Uint8Array(bytes), headers: { 'Content-Type': 'application/octet-stream' } })).status, 401);
    assert.equal(writes.length, 0);
    assert.equal((await folder('invalid/../')).status, 400);
    assert.deepEqual((await Promise.all([folder(marker), folder(marker)])).map(result => result.status).sort(), [201, 409]);
    assert.equal(items.get(marker)?.bytes.length, 0);
    assert.equal((await upload('Project %')).status, 409);

    const key = marker + '本//notes #?%2F.json';
    assert.equal((await upload(key)).status, 201);
    assert.deepEqual(items.get(key), { bytes, type: 'application/json' });
    assert.deepEqual(writes[1], { method: 'PUT', path: providerPath + '/Project%20%25/%E6%9C%AC//notes%20%23%3F%252F.json' });
    assert.equal((await upload(key, Buffer.from('replacement'))).status, 409);
    assert.equal((await folder(key + '/')).status, 409);
    assert.equal((await upload(key + '/nested')).status, 409);
    assert.deepEqual(items.get(key)?.bytes, bytes);
    assert.equal((await upload('zero.bin', Buffer.alloc(0))).status, 201);

    const listed = requireResult(await request<{ key: string; name: string; custom_metadata: object }[]>('GET', root + '/objects', undefined, token));
    assert.deepEqual(listed.map(object => object.key), [marker, key, 'zero.bin']);
    assert.equal(listed[0].name, 'Project %');
    assert.deepEqual(listed[1].custom_metadata, { owner: 'test' });
    const download = await fetch(base + objectPath(key), { headers: { ...auth, Accept: 'text/html' } });
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-type') ?? '', /^application\/json/);
    assert.equal(download.headers.get('content-disposition'), 'attachment');
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
    assert.equal((await fetch(base + objectPath(key) + '/download', { method: 'POST' })).status, 401);
    const grantRequest = await fetch(base + objectPath(key) + '/download', { method: 'POST', headers: auth });
    const grantId = (await grantRequest.json() as { result: { id: string } }).result.id;
    const grantCookie = grantRequest.headers.get('set-cookie') ?? '';
    assert.equal(grantRequest.status, 201);
    assert.match(grantCookie, new RegExp('Path=/api/v1/r2/downloads/' + grantId));
    assert.match(grantCookie, /HttpOnly; SameSite=Strict/);
    const grantUrl = base + '/r2/downloads/' + grantId;
    assert.equal((await fetch(grantUrl)).status, 404);
    const grantHeaders = { Cookie: grantCookie.split(';')[0] };
    const streamed = await fetch(grantUrl, { headers: grantHeaders });
    assert.equal(streamed.status, 200);
    assert.match(streamed.headers.get('content-disposition') ?? '', /filename\*=UTF-8''notes%20%23%3F%252F\.json/);
    assert.deepEqual(Buffer.from(await streamed.arrayBuffer()), bytes);
    assert.equal((await fetch(grantUrl, { headers: grantHeaders })).status, 404);
    assert.equal((await remove(marker)).status, 409);
    assert.equal((await remove(key)).status, 200);
    missingCursor = true;
    assert.equal((await request('GET', root + '/objects', undefined, token)).status, 502);
    assert.equal((await remove(marker)).status, 502);
    assert.ok(items.has(marker));
    missingCursor = false;
    assert.equal((await remove(marker)).status, 200);
    assert.deepEqual(writes.at(-1), { method: 'DELETE', path: providerPath + '/Project%20%25/' });
    assert.ok(!items.has(marker));
    const deletePreview = () => request<{ empty: boolean }>('GET', root + '/delete-preview', undefined, token);
    assert.equal((await request('GET', root + '/delete-preview')).status, 401);
    assert.equal((await request('POST', root, undefined, token)).status, 409);
    assert.match((await request('POST', root, undefined, token)).data.message ?? '', /already uses this name/);
    assert.deepEqual(requireResult(await deletePreview()), { empty: false });
    assert.equal((await request('DELETE', root, undefined, token)).status, 409);
    assert.equal(bucketDeletes, 0);
    assert.equal((await remove('zero.bin')).status, 200);
    assert.deepEqual(requireResult(await deletePreview()), { empty: true });
    assert.equal((await folder('new-marker/')).status, 201);
    assert.equal((await request('DELETE', root, undefined, token)).status, 409);
    assert.equal(bucketDeletes, 0);
    assert.equal((await remove('new-marker/')).status, 200);
    missingCursor = true;
    assert.equal((await deletePreview()).status, 502);
    assert.equal((await request('DELETE', root, undefined, token)).status, 502);
    assert.equal(bucketDeletes, 0);
    missingCursor = false;
    providerConflict = true;
    const rejectedDelete = await request('DELETE', root, undefined, token);
    assert.equal(rejectedDelete.status, 409);
    assert.match(rejectedDelete.data.message ?? '', /no longer empty/);
    providerConflict = false;
    assert.equal((await request('DELETE', root, undefined, token)).status, 200);
    assert.equal(bucketDeletes, 2);

    const resolveDomain = () => request('GET', root + '/domain', undefined, token);
    assert.equal((await request('GET', root + '/domain')).status, 401);
    assert.deepEqual((await resolveDomain()).data, { success: true, result: null });
    managedDomain.enabled = true;
    customDomains = [
      { domain: 'disabled.example.test', enabled: false, status: { ownership: 'active', ssl: 'active' } },
      { domain: 'pending.example.test', enabled: true, status: { ownership: 'active', ssl: 'pending' } },
      { domain: 'https://invalid.example.test', enabled: true, status: { ownership: 'active', ssl: 'active' } },
    ];
    assert.deepEqual(requireResult(await resolveDomain()), { domain: managedDomain.domain, isDevURL: true });
    customDomains.push({ domain: 'active.example.test', enabled: true, status: { ownership: 'active', ssl: 'active' } });
    assert.deepEqual(requireResult(await resolveDomain()), { domain: 'active.example.test', isDevURL: false });
    customUnavailable = true;
    assert.deepEqual(requireResult(await resolveDomain()), { domain: managedDomain.domain, isDevURL: true });
    managedDomain.enabled = false;
    assert.equal((await resolveDomain()).status, 502);

    const getPreview = (file: string, headers = auth) => fetch(base + objectPath(file) + '/preview', { headers });
    const image = await sharp({ create: { width: 32, height: 20, channels: 3, background: '#ff9933' } }).png().toBuffer();
    items.set('nested/picture.png', { bytes: image, type: 'image/png' });
    assert.equal((await getPreview('nested/picture.png', { Authorization: '' })).status, 401);
    const rendered = await getPreview('nested/picture.png');
    assert.equal(rendered.status, 200);
    assert.equal(rendered.headers.get('cache-control'), 'no-store');
    assert.equal(rendered.headers.get('content-type'), 'image/webp');
    assert.equal((await sharp(Buffer.from(await rendered.arrayBuffer())).metadata()).format, 'webp');
    items.set('text.json', { bytes: Buffer.from('{"example":"<script>text</script>"}'), type: 'application/json' });
    const content = await getPreview('text.json');
    assert.match(content.headers.get('content-type') ?? '', /^text\/plain/);
    assert.match(await content.text(), /<script>text<\/script>/);
    items.set('web.html', { bytes: Buffer.from('<html/>'), type: 'text/html' });
    items.set('disguised.png', { bytes: Buffer.from('<svg/>'), type: 'image/png' });
    items.set('invalid.txt', { bytes, type: 'text/plain' });
    items.set('chunked.txt', { bytes: Buffer.alloc(256 * 1024 + 1, 65), type: 'text/plain' });
    for (const [file, status, message] of [
      ['web.html', 415, /Download/], ['disguised.png', 422, /do not match/],
      ['invalid.txt', 422, /UTF-8/], ['chunked.txt', 413, /256 KiB/], ['missing.txt', 404, /no longer exists/],
    ] as const) {
      const response = await getPreview(file);
      assert.equal(response.status, status, file);
      assert.match((await response.json() as { message: string }).message, message);
    }

    const previousKey = process.env.R2_S3_ACCESS_KEY_ID;
    const previousSecret = process.env.R2_S3_SECRET_ACCESS_KEY;
    delete process.env.R2_S3_ACCESS_KEY_ID;
    delete process.env.R2_S3_SECRET_ACCESS_KEY;
    fixture.after(() => {
      if (previousKey === undefined) delete process.env.R2_S3_ACCESS_KEY_ID;
      else process.env.R2_S3_ACCESS_KEY_ID = previousKey;
      if (previousSecret === undefined) delete process.env.R2_S3_SECRET_ACCESS_KEY;
      else process.env.R2_S3_SECRET_ACCESS_KEY = previousSecret;
    });
    const size = 300_000_001;
    const start = (key: string) => request<{ id: string; partSize: number }>('POST', objectPath(key) + '/multipart', { size, contentType: 'video/mp4' }, token);
    assert.equal((await start('sample.mp4')).status, 503);
    assert.deepEqual(requireResult(await request('GET', '/r2/transfers/options', undefined, token)), { multipart: false });
    process.env.R2_S3_ACCESS_KEY_ID = 'fixture';
    process.env.R2_S3_SECRET_ACCESS_KEY = 'fixture';
    assert.deepEqual(requireResult(await request('GET', '/r2/transfers/options', undefined, token)), { multipart: true });
    const multipart = app.get(R2MultipartService) as unknown as { client(accountId: string): S3Client };
    let initiated = 0;
    let aborted = 0;
    let holdPart: (() => void) | undefined;
    let completedCondition: string | undefined;
    fixture.mock.method(multipart, 'client', (accountId: string) => {
      assert.equal(accountId, 'a'.repeat(32));
      return {
        destroy() {},
        async send(command: CreateMultipartUploadCommand | UploadPartCommand | CompleteMultipartUploadCommand | AbortMultipartUploadCommand,
          options: { abortSignal: AbortSignal }) {
          if (command instanceof CreateMultipartUploadCommand) return { UploadId: 'upload-' + ++initiated };
          if (command instanceof AbortMultipartUploadCommand) aborted += 1;
          if (command instanceof UploadPartCommand) {
            assert.equal((command.input.Body as Buffer).byteLength, command.input.ContentLength);
            if (holdPart) {
              holdPart();
              await new Promise<void>((_, reject) => options.abortSignal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true }));
            }
            return { ETag: '"part-' + command.input.PartNumber + '"' };
          }
          if (command instanceof CompleteMultipartUploadCommand) {
            completedCondition = command.input.IfNoneMatch;
            assert.deepEqual(command.input.MultipartUpload?.Parts?.map(part => part.PartNumber),
              Array.from({ length: Math.ceil(size / R2_MULTIPART_PART_BYTES) }, (_, index) => index + 1));
          }
          return {};
        },
      } as unknown as S3Client;
    });
    const partBytes = new Uint8Array(R2_MULTIPART_PART_BYTES);
    const route = (id: string) => root + '/multipart/' + id;
    function sendPart(id: string, number: number, body: Uint8Array<ArrayBuffer>) {
      return fetch(base + route(id) + '/parts/' + number, {
        method: 'PUT', body, headers: { ...auth, 'Content-Type': 'application/octet-stream' },
      });
    }

    const large = requireResult(await start('sample.mp4'));
    assert.equal(large.partSize, R2_MULTIPART_PART_BYTES);
    assert.equal((await sendPart(large.id, 1, partBytes.subarray(0, 1))).status, 400);
    assert.equal((await request('POST', route(large.id) + '/complete', undefined, token)).status, 409);
    for (let offset = 0, part = 1; offset < size; offset += large.partSize, part++) {
      const response = await sendPart(large.id, part, partBytes.subarray(0, Math.min(large.partSize, size - offset)));
      assert.equal(response.status, 200, await response.text());
    }
    const completed = requireResult(await request<{ key: string; size: number }>('POST', route(large.id) + '/complete', undefined, token));
    assert.deepEqual({ key: completed.key, size: completed.size }, { key: 'sample.mp4', size });
    assert.equal(completedCondition, '*');

    const stopped = requireResult(await start('stopped.mp4'));
    const endPart = new Promise<void>(resolve => { holdPart = resolve; });
    const held = sendPart(stopped.id, 1, partBytes);
    await endPart;
    assert.equal((await request('DELETE', route(stopped.id), undefined, token)).status, 200);
    assert.equal((await held).status, 502);
    assert.equal(aborted, 1);
    assert.equal((await request('POST', route(stopped.id) + '/complete', undefined, token)).status, 404);
  });

  await t.test('Gateway log status, activity, and insights require management access and use the configured account', async () => {
    const route = '/logs/import-status';
    assert.equal((await request('GET', route)).status, 401);
    assert.equal((await request('GET', '/logs/events?category=dns')).status, 401);
    assert.equal((await request('GET', '/logs/export?category=dns')).status, 401);
    assert.equal((await request('PATCH', '/notifications/service-alerts', { applicationOrigins: false, cloudflareTunnels: true })).status, 401);
    assert.equal((await request('GET', '/logs/events/example-id?category=http')).status, 401);
    assert.equal((await request('GET', '/logs/analytics?view=overview')).status, 401);
    assert.equal((await request('GET', '/logs/totals')).status, 401);
    assert.equal((await request('GET', '/logs/session-usage')).status, 401);
    assert.equal((await request('GET', '/logs/groups?category=dns&grouping=hostname')).status, 401);
    assert.equal((await request('GET', '/logs/import-history')).status, 401);
    assert.equal((await request('GET', '/logs/labels')).status, 401);
    assert.equal((await request('GET', '/logs/insights')).status, 401);
    assert.equal((await request('GET', '/logs/schedule')).status, 401);
    assert.equal((await request('PATCH', '/logs/schedule', { expression: '0 12 * * *' })).status, 401);
    assert.equal((await request('GET', '/logs/import-run')).status, 401);
    assert.equal((await request('POST', '/logs/import-run')).status, 401);
    assert.equal((await request('POST', '/logs/import-run/example/cancel')).status, 401);
    assert.equal((await request('GET', '/logs/import-range-limits')).status, 401);
    assert.equal((await request('POST', '/logs/import-run', { from: '2026-12-17', through: '2026-12-18' })).status, 401);
    for(const path of ['overview','internet','rankings','entities','details/user/cf-user:fixture','diagnostics','security','mapping-review']) {
      assert.equal((await request('GET', '/analytics/'+path)).status,401);
    }
    assert.equal((await request('POST','/analytics/mapping-review/verify',{})).status,401);
    const labelCache=t.mock.method(app.get(AnalyticsReferenceLabels),'get',()=>({}));
    try {
      const overview=await fetch(base+'/analytics/overview',{headers:{Authorization:'Bearer '+token}});
      assert.equal(overview.status,200);assert.equal(overview.headers.get('cache-control'),'no-store');
      assert.equal((await overview.json()).result.scope.status,'unavailable');
      assert.equal((await request('GET','/analytics/rankings?dimension=unsafe',undefined,token)).status,400);
    } finally { labelCache.mock.restore(); }
    const logsDatabase = app.get(PrismaService);
    const windowEnd = new Date('2026-12-06T18:30:00.000Z');
    const lastSuccessfulFetchAt = new Date('2026-12-06T18:32:10.000Z');
    await logsDatabase.gatewayLogCheckpoint.createMany({ data: [
      { accountId: 'a'.repeat(32), category: 'dns', windowEnd, lastSuccessfulFetchAt },
      { accountId: 'b'.repeat(32), category: 'network', windowEnd, lastSuccessfulFetchAt },
    ] });
    const status = requireResult(await request<GatewayLogImportStatus[]>('GET', route, undefined, token));
    assert.deepEqual(status, [
      { category: 'dns', windowEnd: windowEnd.toISOString(), lastSuccessfulFetchAt: lastSuccessfulFetchAt.toISOString() },
      { category: 'network', windowEnd: null, lastSuccessfulFetchAt: null },
      { category: 'http', windowEnd: null, lastSuccessfulFetchAt: null },
      { category: 'sessions', windowEnd: null, lastSuccessfulFetchAt: null },
    ]);
    const sessions = await fetch(base + '/logs/session-usage?days=1', { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(sessions.status, 200);
    assert.equal(sessions.headers.get('cache-control'), 'no-store');
    assert.equal((await sessions.json()).result.coverage, 'unknown');
    const events = await fetch(base + '/logs/events?category=dns', { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(events.status, 200);
    assert.equal(events.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await events.json(), { success: true, result: { events: [], nextCursor: null } });
    const csv = await fetch(base + '/logs/export?category=dns&days=1&columns=query,action', { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type') ?? '', /^text\/csv/);
    assert.equal(csv.headers.get('cache-control'), 'no-store');
    assert.equal(csv.headers.get('content-disposition'), 'attachment; filename="gateway-dns.csv"');
    assert.equal(await csv.text(), '"Query","Action"\r\n');
    assert.deepEqual(requireResult(await request('GET', '/notifications/service-alerts', undefined, token)),
      { applicationOrigins: false, cloudflareTunnels: false });
    assert.equal((await request('PATCH', '/notifications/service-alerts', { applicationOrigins: 'yes', cloudflareTunnels: true }, token)).status, 400);
    const enabled = { applicationOrigins: false, cloudflareTunnels: true };
    assert.deepEqual(requireResult(await request('PATCH', '/notifications/service-alerts', enabled, token)), enabled);
    assert.deepEqual(requireResult(await request('GET', '/notifications/service-alerts', undefined, token)), enabled);
    await request('PATCH', '/notifications/service-alerts', { ...enabled, cloudflareTunnels: false }, token);
    assert.equal((await request('GET', '/logs/events?category=audit', undefined, token)).status, 400);
    const missingDetail = await fetch(base + '/logs/events/example-id?category=http', { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(missingDetail.status, 404);
    assert.equal(missingDetail.headers.get('cache-control'), 'no-store');
    assert.equal((await request('GET', '/logs/analytics?view=overview&days=400', undefined, token)).status, 400);
    assert.equal((await request('GET', '/logs/analytics?view=overview&part=invalid', undefined, token)).status, 400);
    const totals = await fetch(base + '/logs/totals?days=1', { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(totals.status, 200);
    assert.equal(totals.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await totals.json()).result.categories, ['dns', 'network', 'http'].map(category => ({ category, total: 0, blocked: 0 })));
    assert.equal((await request('GET', '/logs/events?category=dns&actions=invalid', undefined, token)).status, 400);
    assert.deepEqual(requireResult(await request('GET', '/logs/groups?category=dns&grouping=domain&actions=Block&email=user%40example.test', undefined, token)), {
      groups: [], nextCursor: null,
    });
    assert.equal((await request('GET', '/logs/import-history', undefined, token)).status, 200);
    assert.deepEqual(requireResult(await request('GET', '/logs/insights', undefined, token)), {
      dns: {
        from: '2026-12-05T18:30:00.000Z', to: windowEnd.toISOString(), blockedQueries: 0, topNames: [],
      },
      http: null,
    });
    assert.equal((await request('PATCH', '/logs/schedule', { expression: 'invalid' }, token)).status, 400);
    const savedSchedule = requireResult(await request<{ expression: string; source: string }>('PATCH',
      '/logs/schedule', { expression: '0 12 * * *' }, token));
    assert.equal(savedSchedule.expression, '0 12 * * *');
    assert.equal(savedSchedule.source, 'saved');
    assert.deepEqual(requireResult(await request('GET', '/logs/schedule', undefined, token)), savedSchedule);
  });

  await t.test('device details require management access and validate the physical device identifier', async deviceTest => {
    const id = '12345678-1234-7123-8123-123456789012';
    const cloudflare = app.get(CloudflareService);
    const physicalDevice = deviceTest.mock.method(cloudflare, 'getPhysicalDevice', async () => ({
      success: true, result: { id, name: 'Example client', active_registrations: 0 }, errors: [], messages: [],
    }));
    for (const section of ['', '/telemetry', '/registrations', '/history', '/synthetic-tests']) {
      assert.equal((await request('GET', `/devices/${id}${section}`)).status, 401);
      assert.equal((await request('GET', `/devices/not-an-id${section}`, undefined, token)).status, 400);
    }
    assert.equal(physicalDevice.mock.callCount(), 0);
    assert.equal(requireResult(await request<DeviceDetail>('GET', `/devices/${id}`, undefined, token)).name, 'Example client');
    assert.equal(physicalDevice.mock.callCount(), 1);
  });

  await t.test('device profile settings and mutations are protected management routes', async profileTest => {
    const path = '/device-profiles';
    const id = '12345678-1234-4123-8123-123456789012';
    const service = app.get(DeviceProfilesService);
    const list = profileTest.mock.method(service, 'list', async () => ({ profiles: [], errors: [] }));
    for (const [method, route] of [['GET', path], ['GET', `${path}/${id}/deletion-preview`], ['POST', path], ['PATCH', `${path}/${id}`],
      ['PUT', `${path}/${id}/split-tunnels`], ['PUT', `${path}/${id}/fallback-domains`], ['DELETE', `${path}/${id}`]]) {
      assert.equal((await request(method, route)).status, 401);
    }
    assert.equal(list.mock.callCount(), 0);
    const inventory = await request('GET', path, undefined, token);
    assert.equal(inventory.status, 200);
    assert.deepEqual(requireResult(inventory), { profiles: [], errors: [] });
    assert.equal((await request('DELETE', `${path}/${id}`, {}, token)).status, 400);
  });

  await t.test('device control and posture routes require a verified administrator', async () => {
    const id = '12345678-1234-7123-8123-123456789012';
    const registration = '12345678-1234-4123-8123-123456789011';
    const path = `/devices/${id}`;
    const posture = `/devices/posture/${id}`;
    const revoke = `${path}/registrations/${registration}/revocation`;
    for (const [method, route] of [['PATCH', `${path}/tags`], ['POST', `${path}/profile-assignment/review`],
      ['PATCH', `${path}/profile-assignment`], ['GET', revoke], ['POST', revoke], ['GET', posture], ['POST', `${posture}/review`], ['PATCH', posture],
      ['GET', `${path}/actions/revoke`], ['POST', `${path}/actions/revoke`], ['GET', `${path}/actions/delete`], ['POST', `${path}/actions/delete`]]) {
      assert.equal((await request(method, route)).status, 401);
    }
    assert.equal((await request('GET', '/devices?tag=bad-filter', undefined, token)).status, 400);
    assert.equal((await request('PATCH', `${path}/tags`, {}, token)).status, 400);
    assert.equal((await request('PATCH', `${path}/profile-assignment`, {}, token)).status, 400);
    assert.equal((await request('POST', revoke, {}, token)).status, 400);
    assert.equal((await request('POST', `${path}/actions/delete`, {}, token)).status, 400);
    assert.equal((await request('GET', `${path}/actions/invalid`, undefined, token)).status, 400);
    assert.equal((await request('PATCH', posture, {}, token)).status, 400);
  });

  await t.test('local applications save independently and retain optional Access links across imports', async (appTest) => {
    const cloudflare = app.get(CloudflareService);
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result, errors: [], messages: [] });
    const link: CloudflareAccessApplication = { id: 'existing-access', name: 'Existing Access', type: 'bookmark', domain: 'access.example.test' };
    const projection: CloudflareAccessApplication = { id: 'imported-access', name: 'Importable', type: 'bookmark', domain: 'import.example.test' };
    let remote = [link, projection];
    let incomplete = false;
    const provisioned = new Map<string, CloudflareAccessApplication>();
    const getAccess = appTest.mock.method(cloudflare, 'getAccessApp', async (id: string) => reply(provisioned.get(id) ?? remote.find(item => item.id === id)));
    appTest.mock.method(cloudflare, 'getAccessApps', async (page = 1) => ({
      ...reply(incomplete && page > 1 ? [] : remote.slice(page - 1, page)),
      result_info: { page, per_page: 1, total_count: remote.length, total_pages: remote.length, count: 1 },
    }));
    const createPayloads: CloudflareAccessApplication[] = [];
    const publish = appTest.mock.method(cloudflare, 'createAccessApp', async (data: CloudflareAccessApplication) => {
      createPayloads.push(data);
      const created = { ...data, id: `created-access-${createPayloads.length}` };
      provisioned.set(created.id, created);
      return reply(created);
    });
    const remotePolicies: CloudflareAccessPolicy[] = [
      { id: 'allow-policy', name: 'Staff Access', decision: 'allow', account_id: 'account', include: [{ email: { email: 'staff@example.test' } }] },
      { id: 'deny-policy', name: 'Archived Access', decision: 'deny', account_id: 'account', include: [] },
    ];
    appTest.mock.method(cloudflare, 'getAccessPolicies', async (page = 1) => ({
      ...reply(remotePolicies.slice(page - 1, page)),
      result_info: { page, per_page: 1, total_count: 2, total_pages: 2, count: 1 },
    }));
    appTest.mock.method(cloudflare, 'getAccessPolicy', async (id: string) => reply(remotePolicies.find(policy => policy.id === id)));
    appTest.mock.method(cloudflare, 'getAccessApplicationPolicies', async (id: string) =>
      (provisioned.get(id)?.policies ?? []).map(policy => ({
        ...remotePolicies.find(remote => remote.id === policy.id), id: policy.id, reusable: true,
      })));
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
    const duplicate = await request('POST', '/applications', { ...draft, destinationUrl: 'http://LOCALHOST.:4321/a' }, token);
    assert.equal(duplicate.status, 409);
    assert.match(duplicate.data.message || '', /Origin localhost:4321 is already assigned to application "Renamed"/);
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
    assert.equal((await request('POST', '/applications', { ...draft, destinationUrl: 'tcp://localhost:1235', accessAppId: link.id }, token)).status, 409);
    assert.equal((await request('PUT', `/applications/${attachedApp.id}`, { destinationUrl: 'tcp://localhost:4321' }, token)).status, 409);
    const duplicateWarp = await request('POST', '/applications', {
      ...draft, exposureType: ApplicationExposureTypeEnum.WARP, destinationUrl: 'tcp://localhost:4321',
    }, token);
    assert.equal(duplicateWarp.status, 409);
    assert.equal(createPayloads.length, 0);
    assert.equal(requireResult(await request<Application>('GET', `/applications/${attachedApp.id}`, undefined, token)).accessAppId, link.id);
    assert.deepEqual(requireResult(await request<ApplicationAccessOption[]>('GET', '/applications/access-options', undefined, token)).map(option => [option.id, option.linked]), [[link.id, true], [projection.id, false]]);
    assert.equal(publish.mock.callCount(), 0);
    assert.equal(configureTunnel.mock.callCount(), 0);

    const policies = requireResult(await request<ApplicationPolicyOption[]>('GET', '/applications/policy-options', undefined, token));
    assert.deepEqual(policies.map(policy => policy.id), ['deny-policy', 'allow-policy']);
    const accessDraft = { ...draft, destinationUrl: 'tcp://localhost:2345', accessDestination: 'http://192.168.1.20:8080', policy: { type: 'RESTRICTED', policyId: 'allow-policy' } };
    assert.equal((await request('POST', '/applications', { ...accessDraft, accessAppId: link.id }, token)).status, 400);
    assert.equal((await request('POST', '/applications', { ...accessDraft, createAccess: true, accessDestination: undefined }, token)).status, 400);
    const protectedLocal = requireResult(await request<Application>('POST', '/applications', accessDraft, token));
    assert.equal(protectedLocal.exposureType, ApplicationExposureTypeEnum.LOCAL);
    assert.equal(protectedLocal.accessAppId, 'created-access-1');
    assert.equal(protectedLocal.destinationUrl, accessDraft.destinationUrl);
    assert.deepEqual(createPayloads[0].destinations, [{ type: 'private', cidr: '192.168.1.20/32', port_range: '8080' }]);
    assert.deepEqual(createPayloads[0].policies, [{ id: 'allow-policy' }]);
    assert.equal(configureTunnel.mock.callCount(), 0);

    const accessOnly = requireResult(await request<Application>('POST', '/applications', { ...draft, destinationUrl: 'tcp://localhost:3456', createAccess: true, accessDestination: 'https://wiki.internal' }, token));
    assert.equal(accessOnly.accessAppId, 'created-access-2');
    assert.deepEqual(createPayloads[1].destinations, [{ type: 'private', hostname: 'wiki.internal', port_range: '443' }]);
    assert.equal(createPayloads[1].policies, undefined);

    const prisma = app.get(PrismaService);
    const grant = await prisma.accessGrantEmail.findFirstOrThrow({ where: { accessAppId: protectedLocal.accessAppId! } });
    assert.equal(grant.recipient, 'staff@example.test');
    assert.equal(grant.status, 'PENDING');
    assert.equal(await prisma.accessGrantEmail.count(), 1);
    const removed: string[] = [];
    let rollbackBlocked = true;
    appTest.mock.method(cloudflare, 'deleteAccessApp', async (id: string) => {
      if (rollbackBlocked) throw new Error('Simulated temporary Cloudflare failure');
      removed.push(id);
      provisioned.delete(id);
      return reply(null);
    });
    await prisma.$executeRawUnsafe(`CREATE TRIGGER block_test_app BEFORE INSERT ON Application
      WHEN NEW.name = 'App that cannot be saved' BEGIN SELECT RAISE(ABORT, 'Test local save failure'); END`);
    try {
      assert.equal((await request('POST', '/applications', { ...accessDraft, name: 'App that cannot be saved', destinationUrl: 'tcp://localhost:4567' }, token)).status, 502);
      assert.equal(await prisma.application.count({ where: { name: 'App that cannot be saved' } }), 0);
      assert.equal((await request('GET', '/applications/recovery')).status, 401);
      const pending = requireResult(await request<ApplicationRecovery>('GET', '/applications/recovery', undefined, token));
      assert.deepEqual(pending.steps, [{ label: 'Remove new Access app App that cannot be saved', restored: false }]);
      assert.match(pending.failure!, /connectivity and permissions/);
      const row = await prisma.applicationRollback.findUniqueOrThrow({ where: { id: pending.id } });
      assert.match(row.state, /^[a-f0-9]+:[a-f0-9]+:[a-f0-9]+$/);
      assert.equal((await request('POST', '/applications/recovery/' + pending.id + '/retry')).status, 401);
      assert.equal((await request('POST', '/applications', { ...draft, destinationUrl: 'tcp://localhost:5678' }, token)).status, 409);
      rollbackBlocked = false;
      assert.equal((await request('POST', '/applications/recovery/' + pending.id + '/retry', undefined, token)).status, 201);
      assert.deepEqual(removed, ['created-access-3']);
      assert.equal(await prisma.applicationRollback.count(), 0);
      assert.equal(await prisma.accessGrantEmail.count(), 1);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER block_test_app');
    }

    const smtp = app.get(SmtpService);
    const testSend = appTest.mock.method(smtp, 'test', async () => {});
    const smtpDraft = { host: 'draft.example.test', port: 587, username: 'draft-login', sender: 'draft@example.test',
      password: 'test-draft-password', encryption: 'TLS', recipient: 'other@example.test' };
    assert.equal((await request('POST', '/mail/test', smtpDraft)).status, 401);
    assert.equal((await request('POST', '/mail/test', smtpDraft, token)).status, 201);
    assert.deepEqual(testSend.mock.calls[0].arguments, [original.email, smtpDraft]);
    assert.equal((await request('GET', '/mail/access-grants')).status, 401);
    let smtpError: SmtpDeliveryError | undefined = new SmtpDeliveryError('The SMTP server rejected the recipient.');
    const send = appTest.mock.method(smtp, 'sendGrant', async () => {
      if (smtpError) throw smtpError;
    });
    const queue = app.get(AccessGrantMailService);
    await queue.drain();
    assert.equal((await prisma.accessGrantEmail.findUniqueOrThrow({ where: { id: grant.id } })).status, 'FAILED');
    assert.equal((await request('POST', '/mail/access-grants/' + grant.id + '/retry', {}, token)).status, 201);
    smtpError = undefined;
    await queue.drain();
    await queue.drain();
    assert.equal((await prisma.accessGrantEmail.findUniqueOrThrow({ where: { id: grant.id } })).status, 'SENT');
    assert.equal(send.mock.callCount(), 2);
    assert.equal((await request('POST', '/mail/access-grants/' + grant.id + '/retry', {}, token)).status, 409);

    appTest.mock.method(cloudflare, 'updateAccessApp', async (id: string, payload: CloudflareAccessApplication) => {
      const updated = { ...payload, id };
      provisioned.set(id, updated);
      return reply(updated);
    });
    const updated = await request('PUT', '/applications/' + accessOnly.id, {
      accessMode: 'configure', policy: { type: 'RESTRICTED', policyId: 'allow-policy' },
    }, token);
    assert.equal(updated.status, 200);
    const editGrant = await prisma.accessGrantEmail.findFirstOrThrow({ where: { accessAppId: accessOnly.accessAppId! } });
    assert.equal(editGrant.recipient, 'staff@example.test');
    smtpError = new SmtpDeliveryError('SMTP acceptance could not be confirmed.', true);
    await queue.drain();
    assert.equal((await prisma.accessGrantEmail.findUniqueOrThrow({ where: { id: editGrant.id } })).status, 'UNCERTAIN');
    const retryPath = '/mail/access-grants/' + editGrant.id + '/retry';
    assert.equal((await request('POST', retryPath, {}, token)).status, 409);
    assert.equal((await request('POST', retryPath, { confirmUncertain: true }, token)).status, 201);
    smtpError = undefined;
    await queue.drain();
    assert.equal((await prisma.accessGrantEmail.findUniqueOrThrow({ where: { id: editGrant.id } })).status, 'SENT');
    const history = requireResult(await request<AccessGrantEmailHistory>('GET', '/mail/access-grants', undefined, token));
    assert.deepEqual(new Set(history.emails.map(email => email.id)), new Set([grant.id, editGrant.id]));
    assert.equal(history.hasMore, false);
    assert.equal((await request('GET', '/mail/access-grants?page=-2', undefined, token)).status, 400);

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
  await t.test('requires a current application deletion preview and removes a Local record', async () => {
    const local = requireResult(await request<Application>('POST', '/applications', {
      name: 'Local cleanup fixture', destinationUrl: 'tcp://localhost:6681', destinationType: 'URI',
      exposureType: ApplicationExposureTypeEnum.LOCAL,
    }, token));
    const url = '/applications/' + local.id;
    assert.deepEqual(requireResult(await request<ApplicationDnsLookup>('GET', '/dns/application/' + local.id, undefined, token)), {
      applicationId: local.id, updatedAt: local.updatedAt, records: [],
    });
    assert.equal((await request('DELETE', '/dns', { zoneId: 'zone', recordId: 'record' }, token)).status, 400);
    assert.equal((await request('GET', url + '/deletion-preview')).status, 401);
    assert.equal((await request('DELETE', url, undefined, token)).status, 400);
    const preview = requireResult(await request<{ confirmation: string; remove: unknown[] }>('GET', url + '/deletion-preview', undefined, token));
    assert.deepEqual(preview.remove, []);
    assert.equal((await request('DELETE', url, { confirmation: 'stale' }, token)).status, 409);
    assert.equal((await request('DELETE', url, { confirmation: preview.confirmation }, token)).status, 200);
    assert.equal((await request('GET', url + '/deletion-preview', undefined, token)).status, 404);
  });

  await t.test('edits a reusable Access policy in place without dropping provider-only fields or app associations', async policyTest => {
    const cloudflare = app.get(CloudflareService);
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result: structuredClone(result), errors: [], messages: [] });
    const original: CloudflareAccessPolicy = {
      id: 'shared-policy', name: 'Before', account_id: 'account', decision: 'allow', app_count: 2,
      include: [{ login_method: { id: 'managed-provider' } }, { provider_condition: { settings: { value: 'Keep exactly' } } }],
      require: [{ device_posture: { integration_uid: 'device-rule' } }],
      purpose_justification_prompt: 'Keep this prompt', updated_at: '2026-12-01T00:00:00Z',
    };
    const linked = [{ id: 'app-one', name: 'First app', type: 'self_hosted', policies: [{ id: original.id, precedence: 2 }] },
      { id: 'app-two', name: 'Second app', type: 'self_hosted', policies: [{ id: original.id, precedence: 1 }] }];
    policyTest.mock.method(cloudflare, 'getAccessPolicy', async () => reply(original));
    policyTest.mock.method(cloudflare, 'getAllAccessApps', async () => structuredClone(linked));
    const update = policyTest.mock.method(cloudflare, 'updateAccessPolicy', async (id: string, body: Partial<CloudflareAccessPolicy>) =>
      reply({ ...body, id }));
    assert.equal((await request('PUT', '/policies/shared-policy', { changes: { name: 'Edited' } })).status, 401);
    assert.equal((await request('PUT', '/policies/shared-policy', { changes: { name: 'Edited' }, expectedUpdatedAt: 'old' }, token)).status, 409);
    const apps = requireResult(await request<{ id: string }[]>('GET', '/policies/shared-policy/apps', undefined, token));
    assert.deepEqual(apps.map(app => app.id), ['app-one', 'app-two']);
    const invalid = await request('PUT', '/policies/shared-policy', {
      changes: { include: [{ login_method: { id: 'managed-provider' } }] }, expectedUpdatedAt: original.updated_at,
    }, token);
    assert.equal(invalid.status, 400);
    assert.match(invalid.data.message!, /Keep existing Cloudflare-only Include rules/);
    const saved = requireResult(await request<CloudflareAccessPolicy>('PUT', '/policies/shared-policy', {
      changes: { name: 'Edited' }, expectedUpdatedAt: original.updated_at,
    }, token));
    assert.equal(saved.id, original.id);
    assert.equal(saved.name, 'Edited');
    assert.deepEqual(saved.include, original.include);
    assert.deepEqual(saved.require, original.require);
    assert.equal(saved.purpose_justification_prompt, original.purpose_justification_prompt);
    assert.equal(update.mock.callCount(), 1);
    assert.deepEqual(linked.map(app => app.policies[0].precedence), [2, 1]);
  });

  await t.test('creates a reusable policy with advanced selectors and checks malformed rules before calling Cloudflare', async policyTest => {
    const cloudflare = app.get(CloudflareService);
    const create = policyTest.mock.method(cloudflare, 'createAccessPolicy', async (body: Partial<CloudflareAccessPolicy>) => ({
      success: true, result: { ...body, id: 'new-reusable-policy' }, errors: [], messages: [],
    }));
    policyTest.mock.method(cloudflare, 'getAllAccessServiceTokens', async () => [{ id: 'service-token', name: 'Build worker' }]);
    const policy = {
      name: 'Managed devices', decision: 'allow',
      include: [{ oidc: { identity_provider_id: 'oidc-idp', claim_name: 'department', claim_value: 'Engineering' } }],
      require: [{ device_posture: { integration_uid: 'device-rule', account_id: 'a'.repeat(32) } }, { auth_method: { auth_method: 'mfa' } }],
      exclude: [{ geo: { country_code: 'DE' } }],
    };
    const path = '/cloudflare/access/policies';
    assert.equal((await request('POST', path, policy)).status, 401);
    const incomplete = await request('POST', path, { ...policy, exclude: [{ geo: {} }] }, token);
    assert.equal(incomplete.status, 400);
    assert.match(incomplete.data.message!, /Complete Exclude rule 1/);
    assert.equal(create.mock.callCount(), 0);
    assert.equal((await request('GET', '/policies/service-token-options')).status, 401);
    assert.deepEqual(requireResult(await request('GET', '/policies/service-token-options', undefined, token)), [{ id: 'service-token', name: 'Build worker' }]);
    const saved = requireResult(await request<CloudflareAccessPolicy>('POST', path, policy, token));
    assert.deepEqual(saved, { ...policy, id: 'new-reusable-policy' });
    assert.equal(create.mock.callCount(), 1);
  });

  await t.test('requires a live deletion preview on both management APIs', async deletionTest => {
    const cloudflare = app.get(CloudflareService);
    const accountId = await cloudflare.getConfiguredAccountId();
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result, errors: [], messages: [] });
    let attached = false;
    const remove = deletionTest.mock.fn(async (_kind: ReferencedResourceKind, id: string) => reply({ id }));
    deletionTest.mock.method(cloudflare, 'createReferenceDeletionClient', async () => ({
      accountId, resource: async (_kind: ReferencedResourceKind, id: string) => reply({ id, name: id }),
      zones: async () => [], applications: async () => attached ? [{ id: 'policy-app', name: 'Protected app', type: 'self_hosted' }] : [],
      applicationPolicies: async () => [{ id: 'test-policy' }], policies: async () => [], groups: async () => [],
      gatewayRules: async () => reply([]), remove,
    }));
    for (const path of ['/policies/test-policy', '/lists/test-list']) {
      assert.equal((await request('GET', path + '/deletion-preview')).status, 401);
      assert.equal((await request('DELETE', path, undefined, token)).status, 400);
      const preview = requireResult(await request<ResourceDeletionPreview>('GET', path + '/deletion-preview', undefined, token));
      assert.deepEqual(preview.references, []);
      if (path.startsWith('/policies')) {
        attached = true;
        assert.equal((await request('DELETE', path, { confirmation: preview.confirmation }, token)).status, 409);
        attached = false;
      }
      assert.deepEqual(await request('DELETE', path, { confirmation: preview.confirmation }, token), {
        status: 200, data: { success: true, result: null },
      });
    }
    assert.deepEqual(remove.mock.calls.map(call => call.arguments), [['policy', 'test-policy'], ['list', 'test-list']]);
  });

  await t.test('validates and reviews reusable-list changes against live Cloudflare entries and dependencies', async listTest => {
    const cloudflare = app.get(CloudflareService);
    const accountId = await cloudflare.getConfiguredAccountId();
    const id = 'review-list';
    const path = '/lists/' + id;
    const original = { value: 'first@example.test', created_at: 'first' };
    let live: ReusableList = { id, type: 'EMAIL', name: 'Staff', items: [original], created_at: 'initial', updated_at: 'initial', count: 1 };
    let unavailable = false;
    let referenced = true;
    let changedDuringScan = false;
    let simulateNoReadback = false;
    const gatewayRule = { id: 'gateway-email', name: 'Require staff', traffic: '', identity: `identity.email in $${id}`, enabled: true, action: 'block' };
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result, errors: [], messages: [] });
    const patch = listTest.mock.fn(async (_id: string, data: ReusableListChange) => {
      if (!simulateNoReadback) {
        const items = [...live.items!.filter(item => !data.remove?.includes(item.value)),
          ...(data.append ?? []).map(item => ({ ...item, created_at: 'now' }))];
        live = { ...live, items, count: items.length, updated_at: String(patch.mock.callCount() + 1) };
      }
      return reply(structuredClone(live));
    });
    const metadata = listTest.mock.fn(async (_id: string, data: { name?: string; description?: string }) => {
      live = { ...live, ...data };
      return reply(structuredClone(live));
    });
    listTest.mock.method(cloudflare, 'createGatewayListClient', async () => ({ accountId, snapshot: async () => structuredClone(live), patch, metadata }));
    listTest.mock.method(cloudflare, 'createReferenceDeletionClient', async () => ({
      accountId, resource: async () => reply(structuredClone(live)), zones: async () => [], applications: async () => [],
      applicationPolicies: async () => [], policies: async () => [], groups: async () => [],
      gatewayRules: async () => {
        if (unavailable) throw new Error('Provider unavailable');
        if (changedDuringScan) live = { ...live, updated_at: 'external in flight' };
        return reply(referenced ? [gatewayRule] : []);
      },
    }));
    const create = listTest.mock.method(cloudflare, 'createGatewayList', async (data: CreateReusableList) => reply({ ...data, id: 'new-list' }));
    const valid = { name: 'Allowed', type: 'DOMAIN', items: [{ value: ' Éxample.test ' }] };
    assert.equal((await request('POST', '/lists', { ...valid, items: [{ value: '*.example.test' }] }, token)).status, 400);
    assert.equal((await request('POST', '/lists', { ...valid, items: [...valid.items, { value: 'xn--xample-9ua.test' }] }, token)).status, 409);
    assert.equal((await request('POST', '/lists', { ...valid, type: 'unsupported' }, token)).status, 400);
    assert.equal(create.mock.callCount(), 0);
    assert.equal((await request('POST', '/lists', valid, token)).status, 201);
    assert.deepEqual(create.mock.calls[0].arguments[0].items, [{ value: 'Éxample.test' }]);
    assert.deepEqual(requireResult(await request<ReusableList>('GET', path, undefined, token)).items, [original]);
    assert.equal((await request('POST', path, { type: 'DOMAIN', items: [] }, token)).status, 400);
    assert.equal(metadata.mock.callCount(), 0);
    assert.equal(requireResult(await request<ReusableList>('POST', path, { name: 'Updated staff' }, token)).name, 'Updated staff');

    const remove = { remove: ['first@example.test'] };
    const add = { append: [{ value: 'next+ops@example.test', description: 'Ops' }] };
    const preview = async (change: ReusableListChange) => requireResult(await request<ReusableListChangePreview>('POST', path + '/change-preview', change, token));
    assert.equal((await request('POST', path + '/change-preview', remove)).status, 401);
    assert.equal((await request('PATCH', path, remove, token)).status, 400);
    assert.equal((await request('POST', path + '/change-preview', { append: [{ value: 'FIRST@example.test' }] }, token)).status, 409);
    const removePreview = await preview(remove);
    assert.equal(removePreview.remainingCount, 0);
    assert.deepEqual(removePreview.references.map(item => [item.type, item.name]), [['gateway-rule', 'Require staff']]);
    assert.equal((await request('PATCH', path, { ...remove, confirmation: removePreview.confirmation }, token)).status, 409);
    referenced = false;
    assert.equal((await request('PATCH', path, { ...remove, confirmation: removePreview.confirmation, acknowledgeReferences: true }, token)).status, 409);
    const addPreview = await preview(add);
    changedDuringScan = true;
    assert.equal((await request('PATCH', path, { ...add, confirmation: addPreview.confirmation }, token)).status, 409);
    changedDuringScan = false;
    const freshPreview = await preview(add);
    unavailable = true;
    assert.equal((await request('PATCH', path, { ...add, confirmation: freshPreview.confirmation }, token)).status, 502);
    assert.equal(patch.mock.callCount(), 0);
    unavailable = false;
    const added = requireResult(await request<ReusableList>('PATCH', path, { ...add, confirmation: freshPreview.confirmation }, token));
    assert.deepEqual(added.items?.map(item => item.value), ['first@example.test', 'next+ops@example.test']);
    assert.deepEqual(patch.mock.calls[0].arguments, [id, add]);
    referenced = true;
    const confirmedRemoval = await preview(remove);
    simulateNoReadback = true;
    assert.equal((await request('PATCH', path, { ...remove, confirmation: confirmedRemoval.confirmation, acknowledgeReferences: true }, token)).status, 502);
    assert.equal(patch.mock.callCount(), 2);
    simulateNoReadback = false;
    const removed = requireResult(await request<ReusableList>('PATCH', path, { ...remove, confirmation: confirmedRemoval.confirmation, acknowledgeReferences: true }, token));
    assert.deepEqual(removed.items?.map(item => item.value), ['next+ops@example.test']);
  });

  await t.test('creates and reads back DNS, Network, and HTTP rules with their identity conditions', async gatewayTest => {
    const cloudflare = app.get(CloudflareService);
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result, errors: [], messages: [] });
    const rules = new Map<string, CloudflareGatewayRule>();
    const create = gatewayTest.mock.method(cloudflare, 'createGatewayRule', async (body: CloudflareGatewayRule) => {
      if (body.identity === 'invalid Wirefilter') throw new CloudflareRequestError('Rejected', 400, 'Cloudflare 1001: Invalid identity expression.');
      const id = `rule-${rules.size + 1}`;
      const rule = { ...body, id, traffic: body.traffic.trim(), identity: body.identity?.trim() };
      rules.set(id, rule);
      if (body.name === 'Missing identity readback') return reply({ ...rule, identity: undefined });
      return reply(rule);
    });
    gatewayTest.mock.method(cloudflare, 'getGatewayRule', async (id: string) => reply(rules.get(id)));
    gatewayTest.mock.method(cloudflare, 'getGatewayRules', async () => reply([...rules.values()]));
    const basePath = '/firewall/policies';
    const identity = '  (identity.email in $staff or any(identity.oidc_claims[*] == "department=Engineering"))  ';
    assert.equal((await request('POST', basePath, {})).status, 401);
    assert.equal((await request('POST', basePath, { name: 'Invalid', type: 'DNS', action: 'BLOCK', identity: [] }, token)).status, 400);
    assert.equal(create.mock.callCount(), 0);
    for (const [type, filter, traffic] of [
      ['DNS', 'dns', 'dns.fqdn == "example.test"'],
      ['NETWORK', 'l4', 'any(net.dst.ip[*] in {192.0.2.0/24 2001:db8::/32})'],
      ['HTTP', 'http', 'lower(http.request.host) == "example.test"'],
    ]) {
      const data = { name: `${type} rule`, description: 'Matches staff only', type, action: 'BLOCK', traffic, identity, enabled: false };
      const saved = requireResult(await request<FirewallPolicy>('POST', basePath, data, token));
      const sent = create.mock.calls.at(-1)!.arguments[0];
      assert.equal(sent.identity, identity);
      assert.equal(sent.traffic, traffic);
      assert.equal(sent.enabled, false);
      assert.deepEqual(sent.filters, [filter]);
      const read = requireResult(await request<FirewallPolicy>('GET', `${basePath}/${saved.id}`, undefined, token));
      assert.equal(read.identity, identity.trim());
      assert.equal(read.traffic, traffic);
      assert.deepEqual(read, saved);
    }
    assert.ok(requireResult(await request<FirewallPolicy[]>('GET', basePath, undefined, token)).every(rule => rule.identity === identity.trim()));
    const rejected = await request('POST', basePath, { name: 'Bad identity', type: 'DNS', action: 'BLOCK', identity: 'invalid Wirefilter' }, token);
    assert.equal(rejected.status, 400);
    assert.match(rejected.data.message!, /Invalid identity expression/);
    const incomplete = await request('POST', basePath, { name: 'Missing identity readback', type: 'DNS', action: 'BLOCK', identity }, token);
    assert.equal(incomplete.status, 502);
    assert.match(incomplete.data.message!, /did not return all submitted conditions/);
  });

  await t.test('edits, disables and clones a Gateway rule while preserving Cloudflare configuration', async ruleTest => {
    const cloudflare = app.get(CloudflareService);
    const path = '/firewall/policies/dns-original';
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result, errors: [], messages: [] });
    const initial: CloudflareGatewayRule = {
      id: 'dns-original', name: 'DNS original', filters: ['dns'], enabled: true, action: 'block', precedence: 1000,
      traffic: '  dns.fqdn == "example.test"  ', identity: 'identity.email in $staff',
      device_posture: 'any(device_posture.checks.passed[*] in {"managed"})',
      schedule: { mon: '08:00-12:00', time_zone: 'UTC' }, expiration: { expires_at: '2099-04-01T00:00:00Z', duration: 10, expired: false },
      rule_settings: { block_page_enabled: true, block_page: { target_uri: 'https://old.test', include_context: true },
        notification_settings: { enabled: true, msg: 'Keep this message' }, override_host: 'keep.example.test' },
    };
    let live = structuredClone(initial);
    ruleTest.mock.method(cloudflare, 'getGatewayRule', async () => reply(structuredClone(live)));
    const update = ruleTest.mock.method(cloudflare, 'updateGatewayRule', async (_id: string, body: Partial<CloudflareGatewayRule>) => {
      live = { id: 'dns-original', ...body, updated_at: String(update.mock.callCount() + 1) } as CloudflareGatewayRule;
      return reply(structuredClone(live));
    });
    const create = ruleTest.mock.method(cloudflare, 'createGatewayRule', async (body: Partial<CloudflareGatewayRule>) =>
      reply({ ...body, id: 'dns-copy', precedence: 1100 } as CloudflareGatewayRule));
    const loaded = requireResult(await request<FirewallPolicy>('GET', path, undefined, token));
    assert.equal((await request('PATCH', path, { revision: loaded.revision, changes: {} })).status, 401);
    assert.equal((await request('POST', `${path}/clone`, { revision: loaded.revision, changes: {} })).status, 401);
    assert.equal((await request('PATCH', path, { revision: loaded.revision, changes: { traffic: '' } }, token)).status, 400);
    assert.equal((await request('PATCH', path, { revision: loaded.revision, changes: { filters: ['l4'] } }, token)).status, 400);
    const edited = requireResult(await request<FirewallPolicy>('PATCH', path, { revision: loaded.revision,
      changes: { description: 'updated', blockPage: { enabled: true, url: 'https://new.test' }, notificationsEnabled: false },
    }, token));
    assert.equal(edited.description, 'updated');
    const payload = update.mock.calls[0].arguments[1];
    assert.equal(payload.traffic, initial.traffic);
    assert.equal(payload.identity, initial.identity);
    assert.equal(payload.device_posture, initial.device_posture);
    assert.deepEqual(payload.schedule, initial.schedule);
    assert.deepEqual(payload.expiration, initial.expiration);
    assert.deepEqual(payload.rule_settings, { ...initial.rule_settings,
      block_page: { target_uri: 'https://new.test', include_context: true }, notification_settings: { enabled: false, msg: 'Keep this message' } });
    assert.equal(payload.id, undefined);

    assert.equal((await request('PATCH', path, { revision: loaded.revision, changes: { enabled: false } }, token)).status, 409);
    assert.equal(update.mock.callCount(), 1);
    const disabled = requireResult(await request<FirewallPolicy>('PATCH', path, { revision: edited.revision, changes: { enabled: false } }, token));
    assert.equal(disabled.enabled, false);
    const enabled = requireResult(await request<FirewallPolicy>('PATCH', path, { revision: disabled.revision, changes: { enabled: true } }, token));
    assert.equal(enabled.enabled, true);
    const cloned = requireResult(await request<FirewallPolicy>('POST', `${path}/clone`, {
      revision: enabled.revision, changes: { name: 'DNS copy', enabled: true },
    }, token));
    assert.equal(cloned.id, 'dns-copy');
    assert.equal(cloned.enabled, false);
    assert.equal(cloned.precedence, 1100);
    assert.equal(live.enabled, true);
    assert.equal(create.mock.calls[0].arguments[0].precedence, undefined);
    assert.equal(create.mock.calls[0].arguments[0].traffic, initial.traffic);
    assert.deepEqual(create.mock.calls[0].arguments[0].schedule, initial.schedule);
  });

  await t.test('previews and verifies Gateway order, rejects stale moves, and preserves unrelated relative order if a write fails', async orderTest => {
    const cloudflare = app.get(CloudflareService);
    const path = '/firewall/policies/reorder';
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result, errors: [], messages: [] });
    const rules = new Map<string, CloudflareGatewayRule>();
    for (const [id, filter, precedence] of [['one', 'l4', 1], ['two', 'l4', 2], ['other', 'http', 3], ['three', 'l4', 10]] as const) {
      rules.set(id, { id, name: id, filters: [filter], precedence, enabled: true, action: 'block', traffic: 'net.dst.port == 443' });
    }
    orderTest.mock.method(cloudflare, 'getGatewayRule', async (id: string) => reply(structuredClone(rules.get(id))));
    orderTest.mock.method(cloudflare, 'getGatewayRules', async () => reply(structuredClone([...rules.values()])));
    let reject: string | undefined;
    const update = orderTest.mock.method(cloudflare, 'updateGatewayRule', async (id: string, body: Partial<CloudflareGatewayRule>) => {
      if (id === reject) throw new CloudflareRequestError('Provider rejected rule', 422, 'Cloudflare rejected the rule.');
      assert.ok(![...rules.values()].some(rule => rule.id !== id && rule.precedence === body.precedence));
      const saved = { ...rules.get(id)!, ...body, updated_at: String(update.mock.callCount() + 1) };
      rules.set(id, saved);
      return reply(structuredClone(saved));
    });
    const move = { id: 'three', anchorId: 'two', position: 'before' };
    const previewMove = async () => requireResult(await request<FirewallPolicyOrderPreview>('POST', `${path}/preview`, move, token));
    assert.equal((await request('POST', `${path}/preview`, move)).status, 401);
    assert.equal((await request('POST', path, { move })).status, 401);
    assert.equal((await request('POST', `${path}/preview`, { ...move, anchorId: 'other' }, token)).status, 409);
    const preview = await previewMove();
    assert.deepEqual(preview.order.map(({ id, precedence }) => [id, precedence]), [['one', 1], ['three', 2], ['two', 3]]);
    assert.deepEqual(preview.changes.map(({ id, from, to }) => [id, from, to]), [['other', 3, 4], ['two', 2, 3], ['three', 10, 2]]);
    rules.get('one')!.description = 'Changed externally';
    assert.equal((await request('POST', path, { move, confirmation: preview.confirmation }, token)).status, 409);
    assert.equal(update.mock.callCount(), 0);
    const confirmed = await previewMove();
    reject = 'two';
    const failed = await request('POST', path, { move, confirmation: confirmed.confirmation }, token);
    assert.equal(failed.status, 409);
    assert.match(failed.data.message!, /Review the current Cloudflare order/);
    assert.deepEqual([...rules.values()].map(rule => rule.precedence), [1, 2, 4, 10]);
    assert.equal((await request('POST', path, { move, confirmation: confirmed.confirmation }, token)).status, 409);
    reject = undefined;
    const retry = await previewMove();
    const saved = requireResult(await request<FirewallPolicy[]>('POST', path, { move, confirmation: retry.confirmation }, token));
    assert.deepEqual(saved.filter(rule => rule.type === 'NETWORK').sort((a, b) => a.precedence - b.precedence).map(rule => rule.id), ['one', 'three', 'two']);
    assert.equal(rules.get('other')?.precedence, 4);
  });

  await t.test('virtual network name metadata requires authentication and omits removed or unnamed networks', async networkTest => {
    const cloudflare = app.get(CloudflareService);
    const id = '8d29be50-7988-4025-b60d-6212a3026501';
    let unavailable = false;
    const read = networkTest.mock.method(cloudflare, 'getAllVirtualNetworks', async () => {
      if (unavailable) throw new Error('Provider read failed');
      return [
        { id, name: 'Home Network', comment: 'Provider metadata' },
        { id: 'removed', name: 'Old network', deleted_at: '2026-05-01T00:00:00Z' },
        { id: 'unnamed', name: ' ' },
      ];
    });
    const path = '/firewall/policies/virtual_networks';
    assert.equal((await request('GET', path)).status, 401);
    assert.equal(read.mock.callCount(), 0);
    assert.deepEqual(requireResult(await request<FirewallVirtualNetwork[]>('GET', path, undefined, token)), [{ id, name: 'Home Network' }]);
    unavailable = true;
    assert.deepEqual((await request('GET', path, undefined, token)).data, {
      success: false, message: 'Cloudflare could not load the virtual network names.',
    });
  });

  await t.test('queues new grants from a reusable policy edit only for affected users and apps', async policyTest => {
    const cloudflare = app.get(CloudflareService);
    const prisma = app.get(PrismaService);
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result: structuredClone(result), errors: [], messages: [] });
    const email = (value: string) => ({ email: { email: value } });
    let shared: CloudflareAccessPolicy = { id: 'mail-policy', name: 'Mail', account_id: 'account', decision: 'allow',
      include: [email('already@example.test')], reusable: true };
    const linked = [{ id: 'mail-one', name: 'Mail App One', type: 'self_hosted', policies: [{ id: shared.id }] },
      { id: 'mail-two', name: 'Mail App Two', type: 'self_hosted', policies: [{ id: shared.id }] }];
    const block = { ...shared, id: 'blocked', decision: 'deny', include: [email('new@example.test')], precedence: 1 };
    policyTest.mock.method(cloudflare, 'getAccessPolicy', async () => reply(shared));
    policyTest.mock.method(cloudflare, 'getAllAccessApps', async () => structuredClone(linked));
    policyTest.mock.method(cloudflare, 'getAccessApp', async (id: string) => reply(linked.find(app => app.id === id)));
    policyTest.mock.method(cloudflare, 'getAccessApplicationPolicies', async (id: string) => id === 'mail-two'
      ? [block, { ...shared, precedence: 2 }] : [{ ...shared, precedence: 2 }]);
    policyTest.mock.method(cloudflare, 'updateAccessPolicy', async (_id: string, payload: Partial<CloudflareAccessPolicy>) => {
      shared = { ...shared, ...payload };
      return reply(shared);
    });
    const changes = { include: [email('already@example.test'), email('new@example.test'), email('NEW@example.test')] };
    assert.equal((await request('PUT', '/policies/mail-policy', { changes }, token)).status, 200);
    assert.equal((await request('PUT', '/policies/mail-policy', { changes }, token)).status, 200);
    const queued = await prisma.accessGrantEmail.findMany({ where: { accessAppId: { in: linked.map(app => app.id) } } });
    assert.deepEqual(queued.map(row => [row.accessAppId, row.recipient]), [['mail-one', 'new@example.test']]);

    shared = { ...shared, include: [email('already@example.test')] };
    const send = policyTest.mock.method(app.get(SmtpService), 'sendGrant', async () => { throw new Error('Should not send after access is removed'); });
    await app.get(AccessGrantMailService).drain();
    assert.equal(send.mock.callCount(), 0);
    assert.equal((await prisma.accessGrantEmail.findUniqueOrThrow({ where: { id: queued[0].id } })).status, 'CANCELLED');
  });

  await t.test('linking reads current login methods and updates Cloudflare only on request', async loginTest => {
    const cloudflare = app.get(CloudflareService);
    let remote: CloudflareAccessApplication = { id: 'login-app', type: 'rdp', name: 'Remote Desktop',
      allowed_idps: ['pin'], auto_redirect_to_identity: true };
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result: structuredClone(result), errors: [], messages: [] });
    loginTest.mock.method(cloudflare, 'getAccessApp', async () => reply(remote));
    loginTest.mock.method(cloudflare, 'getAllAccessIdentityProviders', async () => [{ id: 'pin', name: 'One-time PIN', type: 'onetimepin' }]);
    const write = loginTest.mock.method(cloudflare, 'updateAccessApp', async (id: string, payload: CloudflareAccessApplication) => {
      remote = { ...payload, id };
      return reply(remote);
    });
    assert.deepEqual(requireResult(await request('GET', '/applications/login-method-options', undefined, token)),
      [{ id: 'pin', name: 'One-time PIN', type: 'onetimepin' }]);
    assert.deepEqual(requireResult(await request('GET', '/applications/access-options/login-app/login-methods', undefined, token)),
      { mode: 'selected', providerIds: ['pin'], instantAuth: true });
    const linked = requireResult(await request<Application>('POST', '/applications', {
      name: 'Linked Local app', exposureType: ApplicationExposureTypeEnum.LOCAL, destinationType: 'URI',
      destinationUrl: 'tcp://internal:6407', accessAppId: 'login-app',
    }, token));
    assert.equal(write.mock.callCount(), 0);
    const edited = requireResult(await request<Application>('PUT', '/applications/' + linked.id, { loginMethods: { mode: 'all' } }, token));
    assert.equal(edited.accessAppId, 'login-app');
    assert.equal(write.mock.callCount(), 1);
    assert.deepEqual(remote.allowed_idps, []);
    assert.equal(remote.auto_redirect_to_identity, false);
  });

  await t.test('Add and Edit publish WARP routes through the authenticated application API', async warpTest => {
    const cloudflare = app.get(CloudflareService);
    const tunnelId = 'warp-tunnel';
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result: structuredClone(result), errors: [], messages: [] });
    let ipRoute: { id: string; network: string; tunnel_id: string } | null = null;
    const hostnameRoutes: { id: string; hostname: string; tunnel_id: string }[] = [];
    warpTest.mock.method(cloudflare, 'getTunnel', async (id: string) => reply({ id }));
    warpTest.mock.method(cloudflare, 'getPrivateNetworkByIp', async () => ipRoute);
    warpTest.mock.method(cloudflare, 'createPrivateNetwork', async (network: string, id: string) => {
      ipRoute = { id: 'app-ip-route', network, tunnel_id: id };
      return reply(ipRoute);
    });
    warpTest.mock.method(cloudflare, 'getAllPrivateHostnameRoutes', async () => hostnameRoutes);
    warpTest.mock.method(cloudflare, 'createPrivateHostnameRoute', async (hostname: string, id: string) => {
      const route = { id: 'app-hostname-route', hostname, tunnel_id: id };
      hostnameRoutes.push(route);
      return reply(route);
    });
    const access = warpTest.mock.method(cloudflare, 'createAccessApp', async () => {
      throw new Error('Route-only WARP unexpectedly created an Access application');
    });
    const submitted = {
      name: 'Private API application', destinationUrl: 'tcp://10.70.0.5:5200', destinationType: 'IP',
      exposureType: ApplicationExposureTypeEnum.WARP, tunnelId,
    };
    const created = requireResult(await request<Application>('POST', '/applications', submitted, token));
    assert.deepEqual(ipRoute, { id: 'app-ip-route', network: '10.70.0.5/32', tunnel_id: tunnelId });
    assert.equal(created.accessAppId, undefined);
    assert.equal(created.tunnelId, tunnelId);
    const edited = requireResult(await request<Application>('PUT', '/applications/' + created.id, {
      destinationUrl: 'tcp://wiki.warp.test:5200', destinationType: 'URI', expectedUpdatedAt: created.updatedAt,
    }, token));
    assert.deepEqual(hostnameRoutes, [{ id: 'app-hostname-route', hostname: 'wiki.warp.test', tunnel_id: tunnelId }]);
    assert.ok(ipRoute);
    assert.equal(edited.id, created.id);
    assert.equal(edited.destinationUrl, 'tcp://wiki.warp.test:5200');
    assert.equal(access.mock.callCount(), 0);
  });

  await t.test('a deleted tunnel hostname stays removed across imports until it is republished', async (hostnameTest) => {
    const cloudflare = app.get(CloudflareService);
    const prisma = app.get(PrismaService);
    const hostname = 'retired.example.test';
    const other = 'retained.example.test';
    const origin = 'tcp://internal:8080';
    const tunnelId = 'route-tunnel';
    const reply = <T,>(result: T): CloudflareResponse<T> => ({ success: true, result: structuredClone(result), errors: [], messages: [] });
    const rule = { hostname, service: origin };
    let config = {
      version: 1, source: 'cloudflare', config: { ingress: [
        { ...rule, path: '/admin' }, rule, { hostname: other, service: origin }, { service: 'http_status:404' },
      ] },
    } as CloudflareTunnelConfig;
    const record = (id: string, name: string) => ({ id, name, type: 'CNAME', content: tunnelId + '.cfargotunnel.com' } as CloudflareDNSRecord);
    let dns = [record('retired-dns', hostname), record('retained-dns', other)];
    const providerApps: (CloudflareAccessApplication & { id: string })[] = [
      { id: 'retired-access', name: 'Retired only', type: 'bookmark', domain: hostname + '/admin' },
      { id: 'retained-access', name: 'Keep other hostname', type: 'self_hosted',
        destinations: [{ type: 'public', uri: hostname }, { type: 'public', uri: other }] },
    ];
    hostnameTest.mock.method(cloudflare, 'importAccountMembers', async () => 0);
    hostnameTest.mock.method(cloudflare, 'getZones', async () => reply([{ id: 'zone', name: 'example.test' }]));
    hostnameTest.mock.method(cloudflare, 'getTunnels', async () => reply([{ id: tunnelId }]));
    hostnameTest.mock.method(cloudflare, 'getDnsRecords', async (_zone: string, host?: string) => reply(host ? dns.filter(item => item.name === host) : dns));
    hostnameTest.mock.method(cloudflare, 'getTunnelConfig', async () => reply(config));
    hostnameTest.mock.method(cloudflare, 'updateTunnelConfig', async (_id: string, next: CloudflareTunnelConfig['config']) => {
      config = { ...config, config: next, version: config.version + 1 };
      return reply(config);
    });
    hostnameTest.mock.method(cloudflare, 'deleteDnsRecord', async (_zone: string, id: string) => {
      dns = dns.filter(item => item.id !== id);
      return reply({ id });
    });
    hostnameTest.mock.method(cloudflare, 'getAllAccessApps', async () => providerApps);
    hostnameTest.mock.method(cloudflare, 'getAllZoneAccessApps', async () => []);
    hostnameTest.mock.method(cloudflare, 'getAccessPolicy', async (id: string) => reply({ id, name: 'Staff', decision: 'allow' }));
    hostnameTest.mock.method(cloudflare, 'getAccessApp', async (id: string) => reply(providerApps.find(item => item.id === id)));
    hostnameTest.mock.method(cloudflare, 'deleteAccessApp', async (id: string) => {
      providerApps.splice(providerApps.findIndex(item => item.id === id), 1);
      return reply(null);
    });
    hostnameTest.mock.method(cloudflare, 'updateAccessApp', async (id: string, patch: CloudflareAccessApplication) => {
      const updated = { ...patch, id };
      providerApps[providerApps.findIndex(item => item.id === id)] = updated;
      return reply(updated);
    });
    const retainedAccess = providerApps.pop()!;
    const applicationCount = await prisma.application.count();
    const rejected = await request<Application>('POST', '/applications', {
      name: 'Rejected protected reference', destinationType: 'URI', destinationUrl: origin,
      exposureType: ApplicationExposureTypeEnum.PUBLIC_WITH_ACCESS, tunnelId, publicUrl: [other],
      policy: { type: 'RESTRICTED', policyId: 'staff-policy' },
    }, token);
    assert.equal(rejected.status, 409);
    assert.match(rejected.data.message || '', /has no self-hosted Access app covering the full hostname/);
    assert.equal(await prisma.application.count(), applicationCount);
    assert.equal(config.version, 1);
    assert.equal(dns.length, 2);
    providerApps.push(retainedAccess);
    const local = { destinationType: 'URI', destinationUrl: origin, exposureType: ApplicationExposureTypeEnum.PUBLIC, tunnelId };
    const single = await prisma.application.create({ data: {
      ...local, accessAppId: 'retired-access', name: 'Only hostname', publicUrl: 'https://' + hostname + '/admin', dnsRecordId: 'retired-dns',
    } });
    const multi = await prisma.application.create({ data: {
      ...local, accessAppId: 'retained-access', name: 'Two hostnames',
      publicUrl: JSON.stringify(['https://' + hostname, 'https://' + other]), dnsRecordId: JSON.stringify(['retired-dns', 'retained-dns']),
    } });
    const shared = await request<Application>('POST', '/applications', {
      ...local, name: 'New app', destinationUrl: 'tcp://different:8080', publicUrl: [other],
    }, token);
    assert.equal(shared.status, 409);
    assert.match(shared.data.message || '', /Public hostname .* is already assigned to application "Two hostnames"/);
    assert.equal(await prisma.application.count(), applicationCount + 2);
    const reference = await prisma.application.create({ data: {
      ...local, name: multi.name, publicUrl: other, dnsRecordId: 'retained-dns', sharedPublicHostnames: JSON.stringify([other]),
    } });
    assert.equal(config.version, 1);
    assert.equal(dns.length, 2);
    const routesUrl = '/tunnels/' + tunnelId + '/hostnames';
    const deletion = { action: 'delete', rule };
    assert.equal((await request('POST', routesUrl + '/preview', deletion)).status, 401);
    const preview = requireResult(await request<TunnelHostnamePreview>('POST', routesUrl + '/preview', deletion, token));
    assert.equal(preview.removedRuleCount, 2);
    assert.deepEqual(preview.accessApplications.map(item => [item.id, item.action]), [
      ['retained-access', 'update'], ['retired-access', 'delete'],
    ]);
    assert.deepEqual(preview.applications.filter(item => item.canDelete).map(item => item.id), [single.id]);
    assert.equal((await request('POST', routesUrl, {
      ...deletion, confirmation: preview.confirmation, deleteApplicationIds: [single.id],
    }, token)).status, 201);
    assert.ok(config.config.ingress.every(item => item.hostname !== hostname));
    assert.deepEqual(dns.map(item => item.name), [other]);
    assert.deepEqual(providerApps.map(item => item.id), ['retained-access']);
    assert.deepEqual(providerApps[0].destinations, [{ type: 'public', uri: other }]);
    assert.equal(await prisma.application.findUnique({ where: { id: single.id } }), null);
    assert.deepEqual(JSON.parse((await prisma.application.findUniqueOrThrow({ where: { id: multi.id } })).publicUrl!), ['https://' + other]);

    // An externally re-created Access app still must not republish a removed route by itself.
    providerApps.push({ id: 'retired-access', name: 'Retired only', type: 'bookmark', domain: hostname + '/admin' });
    await cloudflare.importData();
    assert.equal(await prisma.application.findUnique({ where: { accessAppId: 'retired-access' } }), null);
    const retained = await prisma.application.findUniqueOrThrow({ where: { id: multi.id } });
    assert.deepEqual(JSON.parse(retained.publicUrl!), ['https://' + other]);
    assert.ok(await prisma.application.findUnique({ where: { id: reference.id } }));
    assert.ok(await prisma.unpublishedTunnelHostname.findUnique({ where: { hostname } }));

    await prisma.unpublishedTunnelHostname.update({ where: { hostname }, data: { removedAt: new Date(Date.now() - 1000) } });
    dns.push(record('republished-dns', hostname));
    config.config.ingress.unshift({ ...rule, path: '/admin' });
    await cloudflare.importData();
    assert.ok(await prisma.application.findUnique({ where: { accessAppId: 'retired-access' } }));
    assert.equal(await prisma.unpublishedTunnelHostname.findUnique({ where: { hostname } }), null);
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
