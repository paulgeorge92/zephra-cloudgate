import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication } from '../cloudflare/cloudflare.types';
import type { PrismaService } from '../prisma.service';
import { createServerLogoStorage } from '../setup/server-logo';
import { ApplicationExposureTypeEnum } from '../shared/types';
import { accessGrantContent, type AccessGrantMessage } from './access-grant-email';
import { AccessGrantMailService } from './access-grant-mail.service';
import type { AccessGrantsService } from './access-grants.service';
import type { SmtpService } from './smtp.service';

test('renders escaped content, optional logos, and the approved responsive button', async () => {
  const { html, text, attachments } = await accessGrantContent('alice&ops@example.test', {
    name: 'Reports <West>', logoUrl: 'https://assets.example.test/app.png?a=1&b=2', privateAccess: true,
    link: new URL('http://192.0.2.12:8080/reports'),
  }, 'Zephra & Co');
  assert.match(html!, /Reports &lt;West&gt;/);
  assert.match(html!, /Zephra &amp; Co/);
  assert.match(html!, /alice&amp;ops@example.test/);
  assert.match(html!, /app\.png\?a=1&amp;b=2/);
  assert.match(html!, /href="http:\/\/192\.0\.2\.12:8080\/reports"/);
  assert.match(html!, /Open application/);
  assert.match(html!, /Private access.*Cloudflare WARP/);
  assert.match(html!, /max-width:480px.*max-width:100%/);
  assert.match(html!, /class="grant-button".*max-width:280px/);
  assert.match(html!, /\[if mso\].*width="280"/);
  assert.match(text!, /Reports <West>/);
  assert.match(text!, /Cloudflare WARP/);
  assert.match(text!, /192\.0\.2\.12:8080\/reports/);
  assert.deepEqual(attachments, []);

  const fallback = await accessGrantContent('alice@example.test', { name: 'Reports', privateAccess: true }, 'CloudGate');
  assert.match(fallback.html!, /CloudGate/);
  assert.match(fallback.html!, /&#9729;/);
  assert.match(fallback.html!, /Use the application address provided by your administrator/);
  assert.doesNotMatch(fallback.html!, /<img|href=/);
});

test('embeds a saved upload as an inline PNG and omits a missing application logo', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'cloudgate-mail-logos-'));
  const previousDirectory = process.env.UPLOADS_DIR;
  process.env.UPLOADS_DIR = directory;
  t.after(async () => {
    if (previousDirectory === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previousDirectory;
    await rm(directory, { recursive: true, force: true });
  });
  const png = await sharp({ create: { width: 18, height: 12, channels: 4, background: '#f38020' } }).png().toBuffer();
  const uploaded = await createServerLogoStorage().write(png);
  const { html, attachments } = await accessGrantContent('alice@example.test', {
    name: 'Reports', logoUrl: '/uploads/logo-123-1.png', privateAccess: false,
  }, 'Office', uploaded);
  assert.match(html!, /src="cid:instance-logo@cloudgate"/);
  assert.equal(attachments?.length, 1);
  assert.equal(attachments?.[0].contentType, 'image/png');
  const { format, width, height } = await sharp(attachments?.[0].content as Buffer).metadata();
  assert.deepEqual({ format, width, height }, { format: 'png', width: 80, height: 80 });
});

test('the delivery queue uses a matching private origin or the published Access hostname', async () => {
  const accountId = 'account';
  const row = { id: 'grant', accountId, accessAppId: 'access', applicationName: 'Reports', recipient: 'alice@example.test' };
  const projection = { name: 'Reports', logoUrl: null, exposureType: ApplicationExposureTypeEnum.WARP, destinationUrl: 'http://192.0.2.12:8080/reports' };
  const db = {
    application: { findUnique: async () => projection },
    applicationRollback: { findUnique: async () => null },
    accessGrantEmail: { updateMany: async () => ({ count: 1 }), findMany: async () => [row] },
  } as unknown as PrismaService;
  const accessApp: CloudflareAccessApplication = { id: row.accessAppId, name: row.applicationName, type: 'self_hosted',
    destinations: [{ type: 'private', cidr: '192.0.2.12/32', port_range: '8080', vnet_id: 'network' }],
  };
  const cloudflare = {
    getAccessApp: async () => ({ success: true, result: accessApp }), getConfiguredAccountId: async () => accountId,
  } as unknown as CloudflareService;
  const grants = { recipientDecision: async () => 'explicit' } as unknown as AccessGrantsService;
  const delivered: AccessGrantMessage[] = [];
  const smtp = { sendGrant: async (_recipient: string, message: AccessGrantMessage) => { delivered.push(message); } } as unknown as SmtpService;
  const service = new AccessGrantMailService(db, cloudflare, grants, smtp);

  await service.drain();
  assert.equal(delivered[0].privateAccess, true);
  assert.equal(delivered[0].link?.href, projection.destinationUrl);

  projection.destinationUrl = 'http://192.0.2.12:9090/';
  await service.drain();
  assert.equal(delivered[1].link, undefined);

  projection.exposureType = ApplicationExposureTypeEnum.PUBLIC_WITH_ACCESS;
  accessApp.destinations = [{ type: 'public', uri: 'app.example.test' }];
  await service.drain();
  assert.equal(delivered[2].privateAccess, false);
  assert.equal(delivered[2].link?.href, 'https://app.example.test/');
});
