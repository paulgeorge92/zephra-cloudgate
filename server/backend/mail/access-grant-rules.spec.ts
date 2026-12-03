import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CloudflareAccessPolicy } from '../cloudflare/cloudflare.types';
import { AccessGrantRules } from './access-grant-rules';

const address = (email: string) => ({ email: { email } });
const policy = (data: Partial<CloudflareAccessPolicy>): CloudflareAccessPolicy =>
  ({ id: 'policy', account_id: 'account', name: 'Policy', decision: 'allow', include: [], ...data });
const noGroups = {
  getAccessGrantGroup: async () => { throw new Error('Group unavailable.'); },
  getAccessGrantEmailList: async () => { throw new Error('List unavailable.'); },
};

test('grant notifications honor policy order, exclusions, requirements and prior broad access', async () => {
  const blocked = address('blocked@example.test');
  const excluded = address('excluded@example.test');
  const newAddress = address('New@example.test');
  const already = address('existing@other.test');
  const outside = address('outside@third.test');
  const prior = [policy({ include: [{ email_domain: { domain: '@other.test' } }] })];
  const next = [
    policy({ id: 'allow', precedence: 2, include: [blocked, excluded, newAddress, already, outside, address('new@example.test')],
      require: [{ group: { id: 'team' } }], exclude: [excluded] }),
    policy({ id: 'block', decision: 'deny', precedence: 1, include: [blocked] }),
  ];
  const rules = new AccessGrantRules({ ...noGroups, getAccessGrantGroup: async () => ({
    id: 'team', include: [blocked, excluded, newAddress, already],
  }) });
  assert.deepEqual(await rules.newlyAllowed(prior, next), ['new@example.test']);
  assert.deepEqual(await rules.newlyAllowed(next, next), []);
});

test('grant notifications resolve nested groups and verified lists, and skip unverified recipients', async () => {
  const newAddress = address('new@example.test');
  const temporary = address('temporary@example.test');
  const listValues = ['new@example.test', 'drop@example.test'];
  const rules = new AccessGrantRules({
    getAccessGrantGroup: async id => id === 'team'
      ? { id, include: [{ group: { id: 'nested' } }], exclude: [address('drop@example.test')] }
      : { id, include: [{ email_list: { id: 'list' } }, { group: { id: 'team' } }] },
    getAccessGrantEmailList: async () => listValues,
  });
  assert.deepEqual(await rules.newlyAllowed([], [policy({ include: [{ group: { id: 'team' } }] })]), ['new@example.test']);
  assert.deepEqual(await rules.newlyAllowed([], [policy({ include: [newAddress, temporary],
    require: [{ login_method: { id: 'sso' } }] })]), []);
  assert.deepEqual(await rules.newlyAllowed([], [policy({ include: [{ everyone: {} }] })]), []);
  assert.deepEqual(await rules.newlyAllowed([], [policy({ include: [temporary], approval_required: true })]), []);
  const incomplete = new AccessGrantRules(noGroups);
  assert.equal(await incomplete.recipientDecision([policy({ include: [newAddress], exclude: [{ email_list: { id: 'unavailable' } }] })],
    'new@example.test'), 'unknown');
});
