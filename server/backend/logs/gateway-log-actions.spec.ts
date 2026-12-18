import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeGatewayAction } from './gateway-log-actions';

test('Log Explorer network allow actions render as Allow', () => {
  assert.equal(normalizeGatewayAction('network', 'allowedOnNoRuleMatch'), 'Allow');
  assert.equal(normalizeGatewayAction('network', 'allowedByRule'), 'Allow');
});
