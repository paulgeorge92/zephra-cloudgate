import assert from 'node:assert/strict';
import { test } from 'node:test';
import axios, { type AxiosAdapter } from 'axios';
import { explorerIso, explorerTimestamp, LogExplorerClient, verifiedExplorerSlices, nsPerSecond } from './log-explorer';

const accountId = 'b'.repeat(32);
const datasetId = 'a'.repeat(32);
const start = explorerTimestamp('2026-12-10T23:59:59Z')!;
const window = { from: start, to: start + nsPerSecond };
const auth = { 'X-Auth-Email': 'fixture@example.test', 'X-Auth-Key': 'fixture-key' };

test('preflight and SQL queries use the bound account, validated fields, and global key headers', async t => {
  const adapter = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = adapter; });
  const paths: string[] = [];
  const seen: string[] = [];
  const installer: AxiosAdapter = async request => {
    const base = 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/logs/explorer/';
    const url = request.url!;
    assert.ok(url.startsWith(base));
    assert.equal(request.headers.get('X-Auth-Email'), auth['X-Auth-Email']);
    assert.equal(request.headers.get('X-Auth-Key'), auth['X-Auth-Key']);
    assert.equal(request.headers.has('Authorization'), false);
    const target = url.slice(base.length);
    paths.push(target);
    const core = ['Datetime', 'QueryID', 'QueryName', 'ResolverDecision'];
    let result: unknown;
    if (target === 'datasets/available') result = [{
      dataset: 'gateway_dns', object_type: 'account', timestamp_field: 'Datetime',
      schema: { properties: Object.fromEntries([...core, 'DeviceName'].map(name => [name, { type: 'string' }])) },
    }];
    else if (target === 'datasets') result = [{ dataset: 'gateway_dns', dataset_id: datasetId, object_type: 'account' }];
    else if (target === 'datasets/' + datasetId) result = {
      dataset: 'gateway_dns', dataset_id: datasetId, object_type: 'account', object_id: accountId, enabled: true,
      created_at: '2026-12-01T00:00:00Z', fields: [...core.map(name => ({ name, enabled: true })), { name: 'DeviceName', enabled: false }],
    };
    else {
      assert.equal(request.method, 'post');
      assert.equal(request.headers.get('Content-Type'), 'text/plain');
      assert.match(request.data, /FROM gateway_dns WHERE date >= '2026-12-10' AND date <= '2026-12-10'/);
      assert.match(request.data, /datetime >= '2026-12-10T23:59:59Z' AND datetime < '2026-12-11T00:00:00Z'/);
      seen.push(request.data);
      result = request.data.includes('COUNT(*)') ? [{ Observed: 1 }] :
        [{ Datetime: explorerIso(start), QueryID: 'read-one', QueryName: 'example.test', ResolverDecision: 'allowedRule' }];
    }
    return { data: JSON.stringify({ success: true, result, errors: [], messages: [] }), status: 200, statusText: 'OK', headers: {}, config: request };
  };
  axios.defaults.adapter = installer;
  const client = new LogExplorerClient(accountId, auth);
  const dataset = await client.dataset('dns');
  assert.ok(dataset.unavailable.includes('devicename'));
  assert.deepEqual(dataset.fields, ['datetime', 'queryid', 'queryname', 'resolverdecision']);
  assert.equal(await client.count(dataset, window), 1);
  assert.equal((await client.read(dataset, window, 1000))[0].queryid, 'read-one');
  assert.match(seen[1], /^SELECT datetime, queryid, queryname, resolverdecision .* LIMIT 1000$/);
  await assert.rejects(client.dataset('sessions'), /configured account-level/);
  assert.equal(paths.filter(value => value === 'datasets/available').length, 1);
});

test('a 429 is retried, an authorization rejection and a malformed envelope fail visibly', async t => {
  const adapter = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = adapter; });
  const dataset = { category: 'dns' as const, name: 'gateway_dns', timestamp: 'datetime', fields: ['datetime'],
    unavailable: [], createdAtMs: 0 };
  const client = new LogExplorerClient(accountId, auth);
  let requests = 0;
  axios.defaults.adapter = async config => ({
    config, statusText: '', status: ++requests === 1 ? 429 : 200, headers: { 'retry-after': '0' },
    data: '{"success":true,"result":[{"observed":0}]}',
  });
  assert.equal(await client.count(dataset, window), 0);
  assert.equal(requests, 2);
  axios.defaults.adapter = async config => ({
    config, statusText: '', status: 403, headers: {},
    data: '{"success":false,"errors":[{"code":1000,"message":"provider text"}]}',
  });
  await assert.rejects(client.count(dataset, window), /HTTP 403, codes 1000/);
  axios.defaults.adapter = async config => ({
    config, statusText: '', status: 200, headers: {}, data: '{"success":true,"result":null}',
  });
  await assert.rejects(client.read(dataset, window, 1000), /invalid log result list/);
});

test('a dense whole-second range verifies a larger response without timestamp-only paging', async () => {
  const dataset = { category: 'dns' as const, name: 'gateway_dns', timestamp: 'datetime', fields: ['datetime'],
    unavailable: [], createdAtMs: 0 };
  const rows = Array.from({ length: 1500 }, () => ({ datetime: explorerIso(start) }));
  const limits: number[] = [];
  const provider = { count: async () => rows.length,
    read: async (_dataset: unknown, _interval: unknown, limit: number) => { limits.push(limit); return rows; } };
  for await (const slice of verifiedExplorerSlices(provider, dataset, window)) assert.equal(slice.rows.length, rows.length);
  assert.deepEqual(limits, [10_000]);
});

test('a saturated second uses keyset pages only when Cloudflare verifies unique native identifiers', async t => {
  const adapter = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = adapter; });
  const dataset = { category: 'dns' as const, name: 'gateway_dns', timestamp: 'datetime',
    fields: ['datetime', 'queryid'], unavailable: [], createdAtMs: 0 };
  const client = new LogExplorerClient(accountId, auth);
  const rows = Array.from({ length: 10_001 }, (_, i) => ({
    datetime: explorerIso(start), queryid: 'query-' + String(i).padStart(5, '0'),
  }));
  let unique = true;
  let pages = 0;
  axios.defaults.adapter = async config => {
    const sql: string = config.data;
    let result;
    if (sql.includes('COUNT(DISTINCT queryid)')) result = [{ observed: unique ? rows.length : rows.length - 1 }];
    else if (sql.includes('COUNT(*)')) result = [{ observed: rows.length }];
    else {
      pages += 1;
      assert.match(sql, /ORDER BY queryid ASC LIMIT 1000$/);
      assert.doesNotMatch(sql, /OFFSET/);
      const after = /queryid > '([^']+)'/.exec(sql)?.[1] ?? '';
      result = rows.filter(row => row.queryid > after).slice(0, 1000);
    }
    return { data: { success: true, result }, status: 200, statusText: 'OK', headers: {}, config };
  };
  for await (const slice of verifiedExplorerSlices(client, dataset, window)) assert.equal(slice.rows.length, rows.length);
  assert.equal(pages, 11);
  unique = false;
  await assert.rejects(async () => {
    for await (const slice of verifiedExplorerSlices(client, dataset, window)) assert.fail('Accepted ' + slice.rows.length + ' uncertain rows.');
  }, /Unable to split/);
  assert.equal(pages, 11);
});

test('an unretrievable dense second reports that bulk export is required', async () => {
  const dataset = { category: 'network' as const, name: 'gateway_network', timestamp: 'datetime',
    fields: ['datetime', 'sessionid'], unavailable: [], createdAtMs: 0 };
  const provider = { count: async () => 20_001, read: async () => [], readDense: async () => undefined };
  await assert.rejects(async () => {
    for await (const slice of verifiedExplorerSlices(provider, dataset, window)) assert.fail('Accepted ' + slice.rows.length + ' unverified rows.');
  }, /Use Logpush for bulk export/);
});
