import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkReusableListEntry, reusableListEntryKey as key } from './reusable-list-entry';
import type { ReusableListType } from './types';

test('validates the supported list entry formats and preserves the value sent to Cloudflare', () => {
  const valid: [ReusableListType, string][] = [
    ['DOMAIN', 'éxample.test'], ['EMAIL', 'Owner+ops@example.test'], ['IP', '192.0.2.2/24'], ['IP', '::/0'],
    ['IP', '::ffff:192.0.2.1'], ['URL', 'https://example.test/orders?a=1'], ['SERIAL', 'Acme 001-A'],
    ['DEVICE', '123e4567-e89b-12d3-a456-426614174000'], ['DEVICE', '123e4567e89b12d3a456426614174000'],
    ['AAGUID', '123e4567e89b12d3a456426614174000'],
  ];
  for (const [type, value] of valid) {
    const result = checkReusableListEntry(type, ` ${value} `);
    assert.ok('key' in result, `${type} should accept ${value}`);
    assert.equal(result.value, value);
  }
  const invalid: [ReusableListType, string][] = [
    ['DOMAIN', '*.example.test'], ['DOMAIN', 'https://example.test'], ['DOMAIN', 'a..test'], ['DOMAIN', 'a.test:443'],
    ['EMAIL', 'not-an-email'], ['EMAIL', 'two..dots@example.test'], ['IP', '192.0.2.3/33'], ['IP', '2001:db8::/129'],
    ['IP', '192.0.256.1'], ['IP', '2001:db8::abc::def'], ['URL', 'https://'], ['URL', 'https://user:pass@example.test'],
    ['URL', 'http://example.test/unsafe path'], ['DEVICE', 'device-number'], ['SERIAL', 'serial\n123'],
    ['AAGUID', '123e4567-e89b-12d3-a456-0000'],
  ];
  for (const [type, value] of invalid) assert.ok('error' in checkReusableListEntry(type, value), `${type} should reject ${value}`);
});

test('compares normalized keys without collapsing distinct URL paths or plus-address variants', () => {
  assert.equal(key('DOMAIN', 'éxample.test'), key('DOMAIN', 'xn--xample-9ua.test.'));
  assert.equal(key('URL', 'HTTPS://Example.test:443/orders/'), key('URL', 'https://example.test/orders'));
  assert.notEqual(key('URL', 'https://example.test/Orders'), key('URL', 'https://example.test/orders'));
  assert.notEqual(key('EMAIL', 'owner@example.test'), key('EMAIL', 'owner+team@example.test'));
  assert.equal(key('IP', '192.0.2.17/24'), key('IP', '192.0.2.0/24'));
  assert.equal(key('IP', '2001:0db8:0000:0000::1/64'), key('IP', '2001:db8::/64'));
  assert.equal(key('DEVICE', '123E4567-E89B-12D3-A456-426614174000'), key('DEVICE', '123e4567e89b12d3a456426614174000'));
  const canonicalAaguid = '123e4567e89b12d3a456426614174000';
  assert.deepEqual(checkReusableListEntry('AAGUID', '123E4567-E89B-12D3-A456-426614174000'),
    { key: canonicalAaguid, value: canonicalAaguid });
  assert.equal(key('DEVICE', 'legacy value'), 'legacy value');
});
