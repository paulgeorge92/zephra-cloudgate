import assert from 'node:assert/strict';
import { test } from 'node:test';
import axios, { AxiosError } from 'axios';
import { BadGatewayException } from '@nestjs/common';
import type { PrismaService } from '../prisma.service';
import { CloudflareRequestError, CloudflareService } from './cloudflare.service';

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

test('reads account-scoped service token pages and exposes only selector IDs and names', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const seen: number[] = [];
  axios.defaults.adapter = async config => {
    assert.equal(config.method, 'get');
    assert.equal(new URL(config.url!).pathname, `/client/v4/accounts/${accountId}/access/service_tokens`);
    const { page } = config.params;
    seen.push(page);
    const result = [{ id: `token-${page}`, name: `Token ${page}`, client_id: 'provider-only', client_secret: 'must-not-return' }];
    return { config, status: 200, statusText: 'OK', headers: {}, data: { success: true, result,
      result_info: { page, per_page: 100, total_pages: 2, total_count: 2 },
    } };
  };
  assert.deepEqual(await new CloudflareService(prisma).getAllAccessServiceTokens(), [
    { id: 'token-1', name: 'Token 1' }, { id: 'token-2', name: 'Token 2' },
  ]);
  assert.deepEqual(seen, [1, 2]);
});

test('scopes dependency checks to the configured Cloudflare account and its selected zones', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const calls: string[] = [];
  axios.defaults.adapter = async config => {
    const path = new URL(config.url!).pathname;
    calls.push(`${config.method} ${path}`);
    if (path.endsWith('/zones')) assert.equal(config.params['account.id'], accountId);
    return { config, status: 200, statusText: 'OK', headers: {}, data: { success: true, result: [] } };
  };
  const client = await new CloudflareService(prisma).createReferenceDeletionClient();
  await client.zones();
  await client.applications();
  await client.applicationPolicies('app-id', 'zone-id');
  await client.groups('zone-id');
  await client.postureRules();
  await client.gatewayRules();
  await client.remove('policy', 'policy-id');
  await client.remove('list', 'list-id');
  assert.deepEqual(calls, [
    'get /client/v4/zones',
    `get /client/v4/accounts/${accountId}/access/apps`,
    'get /client/v4/zones/zone-id/access/apps/app-id/policies',
    'get /client/v4/zones/zone-id/access/groups',
    `get /client/v4/accounts/${accountId}/devices/posture`,
    `get /client/v4/accounts/${accountId}/gateway/rules`,
    `delete /client/v4/accounts/${accountId}/access/policies/policy-id`,
    `delete /client/v4/accounts/${accountId}/gateway/lists/list-id`,
  ]);
});

test('virtual network metadata uses the configured account and follows all pages', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const pages: number[] = [];
  const networks = [{ id: 'first', name: 'Earlier network' }, { id: 'second', name: 'Later network' }];
  axios.defaults.adapter = async config => {
    assert.equal(config.method, 'get');
    assert.equal(new URL(config.url!).pathname, `/client/v4/accounts/${accountId}/teamnet/virtual_networks`);
    const { page } = config.params;
    pages.push(page);
    return { config, status: 200, statusText: 'OK', headers: {}, data: {
      success: true, result: [networks[page - 1]], result_info: { page, per_page: 1, total_count: 2 },
    } };
  };
  assert.deepEqual(await new CloudflareService(prisma).getAllVirtualNetworks(), networks);
  assert.deepEqual(pages, [1, 2]);
});

test('reads all Gateway list item pages and detects an incomplete or changing inventory', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const path = `/client/v4/accounts/${accountId}/gateway/lists/list-id`;
  const pages: number[] = [];
  let reads = 0;
  let changing = false;
  let missing = false;
  axios.defaults.adapter = async config => {
    const pathname = new URL(config.url!).pathname;
    const data = pathname === path ? { success: true, result: { id: 'list-id', name: 'Destinations', type: 'DOMAIN',
      count: missing ? 3 : 2, updated_at: changing ? String(++reads) : 'current' } } : (() => {
      assert.equal(pathname, path + '/items');
      const { page, per_page } = config.params;
      assert.equal(per_page, 1000);
      pages.push(page);
      return { success: true, result: [{ value: `item-${page}.test`, description: `page ${page}` }],
        result_info: { page, per_page: 1, total_count: 2 } };
    })();
    return { config, status: 200, statusText: 'OK', headers: {}, data };
  };
  const client = await new CloudflareService(prisma).createGatewayListClient();
  assert.deepEqual((await client.snapshot('list-id')).items?.map(item => [item.value, item.description]),
    [['item-1.test', 'page 1'], ['item-2.test', 'page 2']]);
  assert.deepEqual(pages, [1, 2]);
  missing = true;
  await assert.rejects(client.snapshot('list-id'), /incomplete entries/);
  missing = false;
  changing = true;
  await assert.rejects(client.snapshot('list-id'), /list changed/);
});

test('Gateway creation submits both expressions and redacts Cloudflare validation errors', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const payload = { name: 'Test Gateway rule', action: 'block', filters: ['dns'],
    traffic: 'dns.fqdn == "example.test"', identity: 'identity.email in $staff-list' };
  axios.defaults.adapter = async config => {
    assert.equal(config.method, 'post');
    assert.equal(new URL(config.url!).pathname, `/client/v4/accounts/${accountId}/gateway/rules`);
    assert.deepEqual(JSON.parse(config.data), payload);
    return { config, status: 200, statusText: 'OK', headers: {}, data: {
      success: false, errors: [{ code: 1000, message: `Invalid identity expression for ${email}; key=${apiKey}` }],
    } };
  };
  await assert.rejects(new CloudflareService(prisma).createGatewayRule(payload), (error: unknown) => {
    assert.ok(error instanceof CloudflareRequestError);
    assert.match(error.detail!, /Invalid identity expression/);
    assert.ok(!error.detail!.includes(email));
    assert.ok(!error.detail!.includes(apiKey));
    return true;
  });
});
