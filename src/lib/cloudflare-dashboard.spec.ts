import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getCloudflareDashboardHref } from './cloudflare-dashboard';

const account = 'a'.repeat(32);
const dashboard = `https://dash.cloudflare.com/${account}`;
const zeroTrust = `${dashboard}/one`;

test('links to the configured account and uses the remote resource ID for detail routes', () => {
  assert.equal(getCloudflareDashboardHref(account, { kind: 'firewall', id: 'rule-id' }), `${zeroTrust}/traffic-policies/policies/rule-id/details`);
  assert.equal(getCloudflareDashboardHref(account, { kind: 'device', id: 'device-id' }), `${zeroTrust}/team-resources/devices/device-id`);
  assert.equal(getCloudflareDashboardHref(account, { kind: 'list', id: 'example-list' }), `${zeroTrust}/reusable-components/lists/example-list`);
  assert.equal(getCloudflareDashboardHref(account, { kind: 'policy', id: 'policy-id' }), `${zeroTrust}/access-controls/policies/policy-id`);
  assert.equal(getCloudflareDashboardHref(account, { kind: 'bucket', id: 'bucket-name' }), `${dashboard}/r2/default/buckets/bucket-name`);
  assert.equal(getCloudflareDashboardHref(account, { kind: 'tunnel', id: 'test-tunnel' }), `${dashboard}/tunnels/test-tunnel/overview`);
});

test('requires a valid account and keeps resource IDs within one URL segment', () => {
  for (const invalid of [undefined, '', '0', '../me', 'https://example.test']) {
    assert.equal(getCloudflareDashboardHref(invalid, { kind: 'device', id: 'device-id' }), undefined);
  }
  for (const id of ['', '.', '..']) {
    assert.equal(getCloudflareDashboardHref(account, { kind: 'tunnel', id }), undefined);
    assert.equal(getCloudflareDashboardHref(account, { kind: 'firewall', id }), undefined);
  }
  assert.equal(getCloudflareDashboardHref(account, { kind: 'list', id: 'name/next?include=false#view' }),
    `${zeroTrust}/reusable-components/lists/name%2Fnext%3Finclude%3Dfalse%23view`);
});
