import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import { CloudflareRequestError, type CloudflareService } from './cloudflare.service';
import { ReferenceDeletionService } from './reference-deletion.service';
import type { CloudflareAccessApplication, CloudflareAccessGroup, CloudflareAccessPolicy, CloudflareDevicePostureRule, CloudflareGatewayRule, CloudflareResponse, CloudflareZone } from './cloudflare.types';
import type { ReferencedResourceKind, ReusableList } from '../shared/types';

const account = 'cloudflare-account';
const id = '11111111-1111-4111-a111-111111111111';
const policyId = 'reusable-policy';
const zone = { id: 'zone-a', name: 'example.test', account: { id: account } } as CloudflareZone;

function success<T>(value: T): CloudflareResponse<T> {
  return { success: true, result: structuredClone(value), errors: [], messages: [] };
}

function policy(key: string, include: CloudflareAccessPolicy['include'] = [{ everyone: {} }]): CloudflareAccessPolicy {
  return { id: key, name: key, account_id: account, decision: 'allow', include };
}

function fixture() {
  const state = {
    account,
    policy: { ...policy(policyId), app_count: 0 },
    list: { id, name: 'Team list', type: 'EMAIL', count: 2 } as ReusableList,
    apps: new Map<string, CloudflareAccessApplication[]>([['account', []], [zone.id, []]]),
    groups: new Map<string, CloudflareAccessGroup[]>(),
    attached: new Map<string, CloudflareAccessPolicy[]>(),
    reusable: [] as CloudflareAccessPolicy[],
    posture: [] as CloudflareDevicePostureRule[],
    rules: [] as CloudflareGatewayRule[],
    removed: [] as [ReferencedResourceKind, string][],
    failScan: false,
    partialRules: false,
    rejectRemoval: false,
    mfaListId: null as string | null,
    failMfaRead: false,
  };
  const cloudflare = {
    getConfiguredAccountId: async () => state.account,
    createReferenceDeletionClient: async () => ({
      accountId: state.account,
      resource: async (kind: ReferencedResourceKind) => success(state[kind]),
      zones: async () => [zone],
      applications: async (zoneId?: string) => state.apps.get(zoneId ?? 'account') ?? [],
      policies: async () => state.reusable,
      applicationPolicies: async (appId: string) => {
        if (state.failScan) throw new Error('Cloudflare read failed');
        return state.attached.get(appId) ?? [];
      },
      groups: async (zoneId?: string) => state.groups.get(zoneId ?? 'account') ?? [],
      postureRules: async () => state.posture,
      accessOrganization: async () => {
        if (state.failMfaRead) throw new Error('Cloudflare read failed');
        return success({ name: 'Test team', mfa_config: { required_aaguids: state.mfaListId } });
      },
      gatewayRules: async () => ({ ...success(state.rules), ...(state.partialRules && { result_info: { total_count: 2 } }) }),
      remove: async (kind: ReferencedResourceKind, resourceId: string) => {
        state.removed.push([kind, resourceId]);
        if (state.rejectRemoval) throw new CloudflareRequestError('provider rejected deletion', 409);
        return success({ id: resourceId });
      },
    }),
  } as unknown as CloudflareService;
  return { state, service: new ReferenceDeletionService(cloudflare) };
}

function status(code: number, message: RegExp) {
  return (error: unknown) => error instanceof HttpException && error.getStatus() === code && message.test(error.message);
}

test('finds zone-scoped applications using a reusable policy and blocks deletion', async () => {
  const { state, service } = fixture();
  state.apps.set(zone.id, [{ id: 'app-in-zone', name: 'Zone app', type: 'self_hosted' }]);
  state.attached.set('app-in-zone', [policy(policyId)]);
  state.policy.app_count = 1;
  const preview = await service.preview('policy', policyId);
  assert.deepEqual(preview.references, [{ id: 'app-in-zone', name: 'Zone app', type: 'access-app', zoneId: zone.id, zoneName: zone.name }]);
  assert.equal(preview.confirmation, undefined);
  await assert.rejects(service.delete('policy', policyId, { confirmation: 'a'.repeat(64) }), status(409, /still in use/));
  assert.deepEqual(state.removed, []);
});

test('blocks an unverifiable Cloudflare app count and rejects a failed policy scan', async () => {
  const { state, service } = fixture();
  state.policy.app_count = 1;
  assert.match((await service.preview('policy', policyId)).blocker!, /could not verify/);
  state.apps.set('account', [{ id: 'app', name: 'App on account', type: 'self_hosted' }]);
  state.failScan = true;
  await assert.rejects(service.preview('policy', policyId), status(502, /policies for App on account/));
  await assert.rejects(service.delete('policy', policyId, { confirmation: 'a'.repeat(64) }), status(502, /Deletion is blocked/));
  assert.deepEqual(state.removed, []);
});

test('lists nested Access group, approval list, app-only policy, and Gateway dependencies', async () => {
  const { state, service } = fixture();
  state.groups.set('account', [
    { id: 'team', name: 'Team group', include: [{ email_list: { id } }, { group: { id: 'parent' } }] },
    { id: 'parent', name: 'Parent group', include: [{ group: { id: 'team' } }] },
  ]);
  state.reusable.push(policy('reusable', [{ group: { id: 'parent' } }]), {
    ...policy('approval-policy'), approval_groups: [{ approvals_needed: 1, email_list_uuid: id }],
  }, policy('stale-policy'));
  state.apps.set('account', [{ id: 'app', name: 'App', type: 'self_hosted', policies: [{ id: 'reusable', precedence: 1 }] },
    { id: 'stale-app', name: 'App with an inconsistent policy snapshot', type: 'self_hosted' }]);
  state.attached.set('app', [policy('reusable')]);
  state.attached.set('stale-app', [policy('stale-policy', [{ email_list: { id } }])]);
  state.apps.set(zone.id, [{ id: 'zoned-app', name: 'Zoned app', type: 'self_hosted' }]);
  state.attached.set('zoned-app', [policy('app-only', [{ ip_list: { id } }])]);
  state.rules.push(
    { id: 'disabled-rule', name: 'Disabled Gateway rule', action: 'block', enabled: false, traffic: '', identity: `any(identity.email in $${id})` },
    { id: 'posture-rule', name: 'Posture rule', action: 'allow', enabled: true, traffic: '', device_posture: `device_posture.checks.passed in $${id}` },
    { id: 'literal-rule', name: 'Quoted example', action: 'allow', enabled: true, traffic: `dns.fqdn == "$${id}" or dns.fqdn == r#"literal " $${id}"#` },
    { id: 'prefix-rule', name: 'Different ID', action: 'allow', enabled: true, traffic: `dns.fqdn in $${id}-extra` },
  );
  const preview = await service.preview('list', id);
  assert.deepEqual(preview.references.map(reference => reference.id).sort(), [
    'app', 'app-only', 'approval-policy', 'disabled-rule', 'parent', 'posture-rule', 'reusable', 'stale-app', 'stale-policy', 'team', 'zoned-app',
  ]);
  assert.deepEqual(preview.references.find(reference => reference.id === 'reusable')?.via, ['Parent group']);
  assert.equal(preview.references.find(reference => reference.id === 'app-only')?.application, 'Zoned app');
  assert.equal(preview.confirmation, undefined);
  assert.deepEqual(state.removed, []);
});

test('rechecks a clear preview and blocks new dependencies or incomplete Gateway results', async () => {
  const { state, service } = fixture();
  const confirmation = (await service.preview('list', id)).confirmation!;
  assert.match(confirmation, /^[a-f0-9]{64}$/);
  state.rules.push({ id: 'new', name: 'New rule', action: 'block', enabled: true, traffic: `dns.fqdn in $${id}` });
  await assert.rejects(service.delete('list', id, { confirmation }), status(409, /still in use/));
  state.rules = [];
  state.partialRules = true;
  await assert.rejects(service.delete('list', id, { confirmation }), status(502, /Gateway rules/));
  assert.deepEqual(state.removed, []);
  state.partialRules = false;
  await service.delete('list', id, { confirmation });
  assert.deepEqual(state.removed, [['list', id]]);
});

test('blocks serial number and device ID lists used through posture checks', async () => {
  const { state, service } = fixture();
  state.reusable = [policy('posture-policy', [{ device_posture: { integration_uid: 'posture-id', account_id: account } }])];
  state.apps.set('account', [{ id: 'locked-app', name: 'Managed device app', type: 'self_hosted' }]);
  state.attached.set('locked-app', [policy('posture-policy')]);
  state.rules = [
    { id: 'gateway-check', name: 'Posture Gateway rule', enabled: true, action: 'block', traffic: '',
      device_posture: 'any(device_posture.checks.passed[*] in {"posture-id"})' },
    { id: 'direct-gateway-check', name: 'Direct posture list Gateway rule', enabled: true, action: 'block', traffic: '',
      device_posture: `any(device_posture.checks.passed[*] in {"$${id}"})` },
  ];
  for (const [listType, ruleType] of [['SERIAL', 'serial_number'], ['DEVICE', 'unique_client_id']] as const) {
    state.list.type = listType;
    state.posture = [{ id: 'posture-id', name: 'Managed device check', type: ruleType, input: { id } } as CloudflareDevicePostureRule];
    const preview = await service.preview('list', id);
    assert.deepEqual(preview.references.map(reference => reference.id).sort(), [
      'direct-gateway-check', 'gateway-check', 'locked-app', 'posture-id', 'posture-policy',
    ]);
    assert.equal(preview.references.find(reference => reference.id === 'posture-id')?.type, 'device-posture');
    assert.deepEqual(preview.references.find(reference => reference.id === 'gateway-check')?.via, ['Managed device check']);
    assert.equal(preview.confirmation, undefined);
    await assert.rejects(service.delete('list', id, { confirmation: 'a'.repeat(64) }), status(409, /still in use/));
  }
  assert.deepEqual(state.removed, []);
});

test('finds organization Access MFA references for authenticator lists and fails closed when the lookup fails', async () => {
  const { state, service } = fixture();
  state.list.type = 'AAGUID';
  state.mfaListId = id.toUpperCase();
  const preview = await service.preview('list', id, account);
  assert.deepEqual(preview.references, [{ id: account, name: 'Test team Access MFA', type: 'access-mfa' }]);
  assert.equal(preview.confirmation, undefined);
  await assert.rejects(service.delete('list', id, { confirmation: 'a'.repeat(64) }), status(409, /still in use/));
  await assert.rejects(service.preview('list', id, 'different-account'), status(409, /account changed/));
  state.failMfaRead = true;
  await assert.rejects(service.preview('list', id), status(502, /Access MFA settings/));
  assert.deepEqual(state.removed, []);
});

test('requires confirmation of the current resource and reports a provider conflict', async () => {
  const { state, service } = fixture();
  const confirmation = (await service.preview('policy', policyId)).confirmation!;
  await assert.rejects(service.delete('policy', policyId), status(400, /confirm the current deletion preview/));
  state.policy.name = 'Renamed in Cloudflare';
  await assert.rejects(service.delete('policy', policyId, { confirmation }), status(409, /resource or Cloudflare account changed/));
  assert.deepEqual(state.removed, []);
  state.rejectRemoval = true;
  await assert.rejects(service.delete('policy', policyId, { confirmation: (await service.preview('policy', policyId)).confirmation! }),
    status(409, /Cloudflare rejected deletion/));
  assert.deepEqual(state.removed, [['policy', policyId]]);
});
