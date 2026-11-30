import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Module, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { ApiAccessModule } from '../auth/api-access.module';
import { PrismaService } from '../prisma.service';
import { HttpExceptionFilter } from '../shared/filters/http-exception.filter';
import { SERVER_LOGO_MAX_BYTES } from '../shared/server-branding';
import type { AuthResponse, RequestResponse, ServerLogoUploadResult, ServerProfile } from '../shared/types';
import { createServerLogoStorage } from './server-logo';

@Module({ imports: [ConfigModule.forRoot({ ignoreEnvFile: true, isGlobal: true }), ApiAccessModule] })
class LogoTestModule {}

test('admins can replace and remove the public logo using the configured uploads directory', async (t) => {
  const migrations = join(process.cwd(), 'prisma', 'migrations');
  const fixture = await mkdtemp(join(tmpdir(), 'cloudgate-logo-'));
  const uploadsDir = join(fixture, 'custom-uploads');
  const originalCwd = process.cwd();
  const previousEnv = { DATABASE_URL: process.env.DATABASE_URL, UPLOADS_DIR: process.env.UPLOADS_DIR };
  const lifecycle: { app?: INestApplication } = {};
  t.after(async () => {
    try {
      await lifecycle.app?.close();
    } finally {
      process.chdir(originalCwd);
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(fixture, { recursive: true, force: true });
    }
  });
  process.chdir(fixture);
  process.env.DATABASE_URL = join(fixture, 'test.db');
  process.env.UPLOADS_DIR = uploadsDir;

  const db = new Database(process.env.DATABASE_URL);
  try {
    for (const name of (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()) {
      db.exec(await readFile(join(migrations, name, 'migration.sql'), 'utf8'));
    }
  } finally {
    db.close();
  }

  const app = await NestFactory.create(LogoTestModule, { logger: false, abortOnError: false });
  lifecycle.app = app;
  app.use('/uploads', createServerLogoStorage().router());
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const api = `${base}/api/v1`;
  const prisma = app.get(PrismaService);

  const setup = await fetch(`${api}/auth/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', email: 'admin@example.test', password: 'test-password' }),
  });
  assert.equal(setup.status, 201);
  const session = (await setup.json() as RequestResponse<AuthResponse>).result;
  assert.ok(session);
  const headers = { Authorization: `Bearer ${session.access_token}` };
  const png = Uint8Array.from(await sharp({
    create: { width: 600, height: 300, channels: 3, background: '#123456' },
  }).png().toBuffer());

  function upload(bytes?: Uint8Array<ArrayBuffer>, profile?: ServerProfile, authorization = headers) {
    const form = new FormData();
    if (bytes) form.append('file', new Blob([bytes], { type: 'image/png' }), 'logo.png');
    if (profile) form.append('profile', JSON.stringify(profile));
    return fetch(`${api}/setup/upload-logo`, { method: 'POST', headers: authorization, body: form });
  }

  function saveProfile(data: Partial<ServerProfile>) {
    return fetch(`${api}/setup/server`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
  }

  async function publicLogo() {
    const response = await fetch(`${api}/setup/server`);
    assert.equal(response.status, 200);
    return (await response.json() as RequestResponse<ServerProfile>).result?.logoUrl;
  }

  const legacyUrl = '/uploads/logo-123-456.png';
  await mkdir(join(fixture, 'uploads'));
  await writeFile(join(fixture, legacyUrl), png);
  await writeFile(join(fixture, 'uploads', 'logo-123-456.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await prisma.configuration.create({ data: {
    name: 'server_profile', value: JSON.stringify({ name: 'Legacy', logoUrl: `undefined${legacyUrl}` }),
  } });
  assert.equal(await publicLogo(), legacyUrl);
  assert.equal((await fetch(base + legacyUrl)).status, 200);
  assert.equal((await fetch(`${base}/uploads/logo-123-456.svg`)).status, 404);

  assert.equal((await upload(png, undefined, { Authorization: '' })).status, 401);
  assert.equal((await upload()).status, 400);
  assert.equal((await upload(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status, 400);
  assert.equal((await upload(png.slice(0, 12))).status, 400);
  assert.equal((await upload(new Uint8Array(SERVER_LOGO_MAX_BYTES + 1))).status, 413);
  assert.equal((await saveProfile({ logoUrl: '//example.test/logo.png' })).status, 400);
  assert.equal(await publicLogo(), legacyUrl);

  const created = await upload(png, { name: 'Test branding' });
  assert.equal(created.status, 201);
  const first = (await created.json() as RequestResponse<ServerLogoUploadResult>).result;
  assert.ok(first);
  assert.equal(first.name, 'Test branding');
  assert.match(first.url, /^\/uploads\/logo-[a-f0-9-]+\.webp$/);
  assert.equal(first.url, await publicLogo());
  assert.equal((await fetch(base + legacyUrl)).status, 404);
  assert.deepEqual(await readdir(uploadsDir), [first.url.split('/').pop()]);

  const image = await fetch(base + first.url);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  const metadata = await sharp(Buffer.from(await image.arrayBuffer())).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.width, 512);

  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER reject_profile_update BEFORE UPDATE ON Configuration
    WHEN NEW.name = 'server_profile'
    BEGIN SELECT RAISE(ABORT, 'Test profile write failure'); END
  `);
  try {
    assert.equal((await upload(png)).status, 500);
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER reject_profile_update');
  }
  assert.equal(await publicLogo(), first.url);
  assert.deepEqual(await readdir(uploadsDir), [first.url.split('/').pop()]);

  const replaced = await upload(png);
  assert.equal(replaced.status, 201);
  const second = (await replaced.json() as RequestResponse<ServerLogoUploadResult>).result;
  assert.ok(second);
  assert.notEqual(second.url, first.url);
  assert.equal(second.name, 'Test branding');
  assert.equal(await publicLogo(), second.url);
  assert.equal((await fetch(base + first.url)).status, 404);
  assert.equal((await saveProfile({ logoUrl: first.url })).status, 409);

  const jpeg = Uint8Array.from(await sharp(png).jpeg().toBuffer());
  const webp = Uint8Array.from(await sharp(png).webp().toBuffer());
  const concurrent = await Promise.all([upload(jpeg), upload(webp)]);
  assert.deepEqual(concurrent.map(response => response.status), [201, 201]);
  const activeUrl = await publicLogo();
  assert.ok(activeUrl);
  assert.deepEqual(await readdir(uploadsDir), [activeUrl.split('/').pop()]);

  assert.equal((await saveProfile({ logoUrl: 'https://example.test/logo.png' })).status, 201);
  assert.equal(await publicLogo(), 'https://example.test/logo.png');
  assert.equal((await fetch(base + activeUrl)).status, 404);
  assert.equal((await saveProfile({ logoUrl: '/logo.png' })).status, 201);
  assert.equal(await publicLogo(), '/logo.png');
  assert.equal((await saveProfile({ logoUrl: '' })).status, 201);
  assert.equal(await publicLogo(), '');
  assert.deepEqual(await readdir(uploadsDir), []);
});
