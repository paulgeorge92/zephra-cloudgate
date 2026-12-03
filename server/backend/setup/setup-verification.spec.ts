import assert from 'node:assert/strict';
import { test } from 'node:test';
import axios, { AxiosError } from 'axios';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { PrismaService } from '../prisma.service';
import { SetupService } from './setup.service';

const email = 'test@example.test';
const apiKey = 'test-global-key';
const accountId = 'a'.repeat(32);
const user = { success: true, result: { email } };
const account = { success: true, result: { id: accountId, name: 'Test account' } };

test('verification requires a matching authenticated user and accessible account', async (t) => {
  const cases = [
    { name: 'rejected key', first: { success: false, result: null }, second: account, expected: [false, false] },
    { name: 'mismatched email', first: { success: true, result: { email: 'other@example.test' } }, second: account, expected: [false, false] },
    { name: 'inaccessible account', first: user, second: { success: false, result: null }, expected: [true, false] },
    { name: 'mismatched account ID', first: user, second: { success: true, result: { id: 'b'.repeat(32) } }, expected: [true, false] },
    { name: 'matching details', first: user, second: account, expected: [true, true] },
  ];
  for (const { name, first, second, expected } of cases) {
    await t.test(name, async (testContext) => {
      const paths: string[] = [];
      testContext.mock.method(axios, 'get', async (url: string, options: { headers: Record<string, string> }) => {
        paths.push(new URL(url).pathname);
        assert.deepEqual(options.headers, { 'X-Auth-Email': email, 'X-Auth-Key': apiKey });
        return { status: 200, data: paths.length === 1 ? first : second };
      });

      const service = new CloudflareService({} as PrismaService);
      const result = await service.verifyCredentials(email, accountId, apiKey);
      assert.deepEqual([result.credentials.success, result.account.success], expected);
      assert.deepEqual(paths, expected[0] ? ['/client/v4/user', '/client/v4/accounts/' + accountId] : ['/client/v4/user']);
      assert.equal(result.accountName, expected[1] ? 'Test account' : undefined);
    });
  }
});

test('network failure leaves both verification checks incomplete', async (t) => {
  t.mock.method(axios, 'get', async () => { throw new AxiosError('Timed out', 'ECONNABORTED'); });
  const result = await new CloudflareService({} as PrismaService).verifyCredentials(email, accountId, apiKey);
  assert.equal(result.credentials.success, false);
  assert.equal(result.account.success, false);
  assert.match(result.credentials.message, /User details: Cloudflare request timed out \(ECONNABORTED\)/);
});

test('verification reports Cloudflare status, code, and message while redacting the key', async (t) => {
  t.mock.method(axios, 'get', async (url: string) => url.endsWith('/user')
    ? { status: 200, data: user }
    : { status: 403, data: { success: false, errors: [{ code: 10000, message: `Access denied for ${apiKey}` }] } });
  const result = await new CloudflareService({} as PrismaService).verifyCredentials(email, accountId, apiKey);
  assert.equal(result.credentials.success, true);
  assert.equal(result.account.success, false);
  assert.equal(result.account.message, 'Account details (HTTP 403): Cloudflare 10000: Access denied for [redacted]');
});

test('completion refuses failed verification and credentials changed during verification', async () => {
  const values = new Map([
    ['cf_email', email], ['cf_account_id', accountId], ['cf_global_api_key', apiKey], ['setup_complete', '1'],
  ]);
  const configuration = {
    count: async () => values.size,
    findFirst: async () => ({ value: values.get('setup_complete') }),
    findMany: async ({ where }: { where: { name: string | { in: string[] } } }) => {
      const names = typeof where.name === 'string' ? [where.name] : where.name.in;
      return names.filter(name => values.has(name)).map(name => ({ id: name, name, value: values.get(name) }));
    },
    update: async ({ where, data }: { where: { id: string }; data: { value: string } }) => values.set(where.id, data.value),
  };
  const store = { configuration };
  const prisma = { ...store, $transaction: (fn: (db: typeof store) => unknown) => fn(store) } as unknown as PrismaService;
  let succeeds = false;
  let changesDuringVerification = false;
  const cloudflare = {
    async verifyCredentials() {
      if (changesDuringVerification) values.set('cf_global_api_key', 'new-key');
      const check = { success: succeeds, message: 'Test verification' };
      return { credentials: check, account: check };
    },
  } as unknown as CloudflareService;
  const service = new SetupService(prisma, cloudflare);

  assert.equal(await service.isSetupComplete(), false);
  assert.equal((await service.completeSetup()).success, false);
  assert.equal(values.get('setup_complete'), '1');

  succeeds = true;
  changesDuringVerification = true;
  assert.equal((await service.completeSetup()).success, false);
  assert.equal(await service.isSetupComplete(), false);

  changesDuringVerification = false;
  assert.equal((await service.verifySetup()).success, true);
  assert.equal(await service.isSetupComplete(), false);
  assert.equal((await service.completeSetup()).success, true);
  assert.equal(await service.isSetupComplete(), true);
});
