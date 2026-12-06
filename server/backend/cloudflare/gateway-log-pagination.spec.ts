import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectGatewayLogs, gatewayLogPages } from './gateway-log-pagination';

const query = 'from=100&to=200&page=99&limit=5';
const response = (logs: { id: string }[]) => ({ success: true, result: { time: 0, logs }, messages: [], errors: [] });

test('Gateway pagination fixes the window and reads until the provider returns an empty page', async () => {
  const requests: string[][] = [];
  const pages = gatewayLogPages('DNS', query, row => row.id, async params => {
    requests.push([params.get('from')!, params.get('to')!, params.get('page')!, params.get('limit')!]);
    return response(params.get('page') === '1' ? [{ id: 'first' }] : []);
  });
  assert.deepEqual(await collectGatewayLogs(pages), [{ id: 'first' }]);
  assert.deepEqual(requests, [['100', '200', '1', '5000'], ['100', '200', '2', '5000']]);
});

test('Gateway pagination rejects reordered repeats, missing IDs, and nonempty pages beyond the bound', async () => {
  let requests = 0;
  const reordered = gatewayLogPages('HTTP', query, row => row.id, async () => {
    const ids = ++requests === 1 ? ['a', 'b'] : ['b', 'a'];
    return response(ids.map(id => ({ id })));
  });
  await assert.rejects(collectGatewayLogs(reordered), /HTTP logs, page 2.*repeated/);
  const invalid = gatewayLogPages('Network', query, row => row.id, async () => response([{ id: '' }]));
  await assert.rejects(collectGatewayLogs(invalid), /missing its Cloudflare event ID/);
  const bounded = gatewayLogPages('DNS', query, row => row.id, async params => response([{ id: params.get('page')! }]), 2);
  await assert.rejects(collectGatewayLogs(bounded), /DNS logs, page 3.*pagination limit/);
});

test('Gateway pagination reports incomplete provider responses and redacts failed request details', async () => {
  const failed = gatewayLogPages<{ id: string }>('Network', query, row => row.id, async () => {
    throw new Error('server debug string with sensitive material');
  });
  await assert.rejects(collectGatewayLogs(failed), { message: 'Network logs, page 1. Cloudflare could not return this page.' });
  const rejected = gatewayLogPages('HTTP', query, row => row.id, async () => ({ ...response([]), success: false }));
  await assert.rejects(collectGatewayLogs(rejected), /incomplete log page/);
});
