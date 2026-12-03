import assert from 'node:assert/strict';
import { test } from 'node:test';
import axios, { AxiosError } from 'axios';
import { BadGatewayException } from '@nestjs/common';
import type { PrismaService } from '../prisma.service';
import { CloudflareService } from './cloudflare.service';

const apiKey = 'test-global-key';
const email = 'admin@example.test';
const accountId = 'a'.repeat(32);
const prisma = {
  configuration: {
    count: async () => 3,
    findMany: async () => [
      { name: 'cf_global_api_key', value: apiKey },
      { name: 'cf_email', value: email },
      { name: 'cf_account_id', value: accountId },
    ],
  },
} as unknown as PrismaService;

test('Access creation reports sanitized Cloudflare rejection or network details', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const service = new CloudflareService(prisma);
  const app = { name: 'Example', type: 'self_hosted' as const, domain: 'example.test' };

  const expectFailure = (pattern: RegExp) => assert.rejects(service.createAccessApp(app), (error: unknown) => {
    assert.ok(error instanceof BadGatewayException);
    assert.match(error.message, pattern);
    assert.ok(!error.message.includes(apiKey));
    assert.ok(!error.message.includes(email));
    assert.ok(!error.message.includes('private-response-body'));
    return true;
  });

  axios.defaults.adapter = async config => {
    const response = {
      config, status: 400, statusText: 'Bad Request', headers: {},
      data: {
        errors: [{ code: 12130, message: `Invalid domain for ${email}; key ${apiKey}` }],
        other: 'private-response-body',
      },
    };
    throw new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, undefined, response);
  };
  await expectFailure(/HTTP 400.*Cloudflare 12130: Invalid domain for \[redacted\]/);

  axios.defaults.adapter = async config => ({
    config, status: 200, statusText: 'OK', headers: {},
    data: { success: false, errors: [{ code: 10001, message: 'Policy is unavailable.' }] },
  });
  await expectFailure(/Cloudflare 10001: Policy is unavailable/);

  axios.defaults.adapter = async () => { throw new AxiosError('Timed out', 'ECONNABORTED'); };
  await expectFailure(/Could not reach the Cloudflare API \(ECONNABORTED\)/);
});

test('Access reads and mutations use the account or zone endpoint for the selected application', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const calls: string[] = [];
  axios.defaults.adapter = async config => {
    calls.push(`${config.method} ${new URL(config.url!).pathname}`);
    return { config, status: 200, statusText: 'OK', headers: {}, data: { success: true, result: { id: 'app-id' } } };
  };
  const service = new CloudflareService(prisma);
  const app = { name: 'Example', type: 'self_hosted' as const, domain: 'example.test' };
  await service.getAccessApp('app-id', 'zone-id');
  await service.updateAccessApp('app-id', app, 'zone-id');
  await service.deleteAccessApp('app-id', 'zone-id');
  await service.createAccessApp(app, 'zone-id');
  await service.deleteAccessApp('app-id');
  assert.deepEqual(calls, [
    'get /client/v4/zones/zone-id/access/apps/app-id',
    'put /client/v4/zones/zone-id/access/apps/app-id',
    'delete /client/v4/zones/zone-id/access/apps/app-id',
    'post /client/v4/zones/zone-id/access/apps',
    `delete /client/v4/accounts/${accountId}/access/apps/app-id`,
  ]);
});
