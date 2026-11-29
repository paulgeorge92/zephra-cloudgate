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
import { AuthModule } from './auth.module';
import { UsersModule } from '../users/users.module';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { HttpExceptionFilter } from '../shared/filters/http-exception.filter';
import type { AuthResponse, RequestResponse, UpdateAdminProfileResult, User } from '../shared/types';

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

@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), AuthModule, UsersModule] })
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
  assert.equal((await request('POST', '/auth/login', { email: 'final@example.test', password: 'final-password' })).status, 200);

  const jwt = app.get(JwtService, { strict: false });
  const expired = jwt.sign({ sub: adminId, ver: 2, iat: Math.floor(Date.now() / 1000) - 7 * 86400 - 1 }, { secret });
  const legacy = jwt.sign({ sub: adminId }, { secret });
  const directoryToken = jwt.sign({ sub: renamed.id, ver: 2 }, { secret });
  for (const invalid of [expired, legacy, directoryToken]) {
    assert.equal((await request('GET', '/auth/me', undefined, invalid)).status, 401);
  }
});
