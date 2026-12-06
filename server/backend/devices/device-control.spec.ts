import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { BadGatewayException, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareDevicePostureRule, CloudflareDeviceRegistration } from '../cloudflare/cloudflare.types';
import { ReferenceDeletionService } from '../cloudflare/reference-deletion.service';
import type { PrismaService } from '../prisma.service';
import { deviceProfileTags } from '../shared/device-profile-fields';
import { DeviceControlService } from './device-control.service';
import { DevicePostureService } from './device-posture.service';

const account = 'a'.repeat(32);
const id = '12345678-1234-7123-8123-123456789012';
const registrationId = '12345678-1234-4123-8123-123456789011';
const profileId = '12345678-1234-4123-8123-123456789013';
const priorityId = '12345678-1234-4123-8123-123456789014';
const checkId = '12345678-1234-4123-8123-123456789015';
const devicePath = `/devices/physical-devices/${id}`;
const profilePath = `/devices/policy/${profileId}`;
const registrationPath = `/devices/registrations/${registrationId}`;
const tag = deviceProfileTags.warp;
const root = `https://api.cloudflare.com/client/v4/accounts/${account}`;
const revokedAt = '2026-12-06T00:00:00.000Z';

function fixture(t: TestContext) {
  const prisma = { configuration: {
    count: async () => 3,
    findMany: async () => [
      { name: 'cf_account_id', value: account }, { name: 'cf_email', value: 'admin@example.test' },
      { name: 'cf_global_api_key', value: 'test-only' },
    ],
  } } as unknown as PrismaService;
  const cloudflare = new CloudflareService(prisma);
  const control = new DeviceControlService(cloudflare);
  const posture = new DevicePostureService(cloudflare, new ReferenceDeletionService(cloudflare));
  const profile = { policy_id: profileId, name: 'Staff WARP', profile_type: 'warp', enabled: true, precedence: 20, match: 'os.name == "linux"' };
  const priority = { policy_id: priorityId, name: 'Admin WARP', profile_type: 'warp', enabled: true, precedence: 10, match: 'os.name == "windows"' };
  const registration = {
    id: registrationId, device: { id }, registration_type: 'warp', user: { id: 'user', email: 'user@example.test' }, revoked_at: '',
  };
  const rule: CloudflareDevicePostureRule = {
    id: checkId, type: 'file', name: 'Managed file', input: { path: '/old', operating_system: 'linux', provider_field: { keep: true } }, schedule: '5m',
  };
  const savePosture: (updated: CloudflareDevicePostureRule, previous: CloudflareDevicePostureRule) => CloudflareDevicePostureRule = updated => updated;
  const data = {
    device: { id, name: 'Office laptop', active_registrations: 1, deleted_at: '',
      tags: { team: 'office' } as Record<string, string>, last_seen_registration: { policy: { id: priorityId, name: priority.name } } },
    registration, profile, priority,
    deviceRegistrations: [registration] as CloudflareDeviceRegistration[],
    repeatedRegistrationCursor: false, keepDeviceRegistrations: false, missingDevice: false, returnMissingAfterDelete: false,
    rule, postureReadDelay: 0, savePosture,
    gateway: true, missingDependencies: false, failProfileWrite: false, staleReadback: false, conflictingTag: false, missingRevocationReadback: false,
  };
  const writes: unknown[][] = [];
  let previousPosture: CloudflareDevicePostureRule | undefined;
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  axios.defaults.adapter = async config => {
    const path = config.url?.replace(root, '');
    const body = config.data === undefined ? undefined : JSON.parse(config.data);
    if (config.method !== 'get') writes.push([config.method, path, body, config.params]);
    const reply = (result: unknown, success = true) => httpResponse(config, result, success);
    switch (`${config.method}:${path}`) {
      case `get:${devicePath}`:
        if (data.missingDevice) throw new AxiosError('Not found', 'ERR_BAD_REQUEST', config, undefined, {
          ...reply(null, false), status: 404,
        });
        return reply(data.device);
      case `delete:${devicePath}`:
        data.device.deleted_at = revokedAt;
        data.device.active_registrations = 0;
        data.missingDevice = data.returnMissingAfterDelete;
        if (!data.keepDeviceRegistrations) {
          data.deviceRegistrations.forEach(registration => { registration.deleted_at = revokedAt; });
        }
        return reply({});
      case `post:${devicePath}/revoke`:
        if (!data.missingRevocationReadback) {
          for (const registration of data.deviceRegistrations) {
            if (registration.registration_type === 'warp' && !registration.deleted_at && !registration.revoked_at) registration.revoked_at = revokedAt;
          }
          data.device.active_registrations = data.deviceRegistrations.filter(registration => !registration.deleted_at && !registration.revoked_at).length;
        }
        return reply({});
      case `patch:${devicePath}`:
        if (!data.staleReadback) data.device.tags = body.tags;
        return reply(data.device);
      case `get:${profilePath}`: return reply(data.profile);
      case `patch:${profilePath}`:
        if (data.failProfileWrite) return reply(null, false);
        data.profile.match = body.match;
        return reply(data.profile);
      case 'get:/devices/policies': return reply([data.profile, data.priority]);
      case 'get:/devices/physical-devices':
        assert.equal(config.params.tag, `${tag}:${profileId}`);
        assert.equal(config.params.active_registrations, 'include');
        return reply(data.conflictingTag ? [{ id: 'other-device', tags: { [tag]: profileId } }] : []);
      case 'get:/devices/registrations': {
        if (config.params.sort_by !== 'id') return reply([data.registration]);
        assert.equal(config.params['device.id'], id);
        assert.equal(config.params.status, 'all');
        const page = config.params.cursor ? data.deviceRegistrations.slice(1) : data.deviceRegistrations.slice(0, 1);
        const cursor = data.repeatedRegistrationCursor || (!config.params.cursor && data.deviceRegistrations.length > 1) ? 'next' : undefined;
        return httpResponse(config, page, true, { cursor });
      }
      case `get:${registrationPath}`: return reply(data.registration);
      case 'post:/devices/registrations/revoke':
        if (!data.missingRevocationReadback) data.registration.revoked_at = revokedAt;
        return reply({});
      case `get:/devices/posture/${checkId}`:
        if (previousPosture && data.postureReadDelay > 0) {
          data.postureReadDelay--;
          return reply(previousPosture);
        }
        return reply(data.rule);
      case `put:/devices/posture/${checkId}`:
        previousPosture = data.rule;
        data.rule = data.savePosture({ ...body, id: checkId }, previousPosture);
        return reply(data.rule);
      case 'get:https://api.cloudflare.com/client/v4/zones': return reply([]);
      case 'get:/access/groups': return reply([{ id: 'group', name: 'Managed group', include: [{ device_posture: { integration_uid: checkId } }] }]);
      case 'get:/access/policies': return reply([{ id: 'policy', name: 'Require managed device', include: [], require: [{ group: { id: 'group' } }] }]);
      case 'get:/access/apps': return reply([{ id: 'app', name: 'Internal app', type: 'self_hosted', policies: [{ id: 'policy' }] }]);
      case 'get:/access/apps/app/policies': return reply([{ id: 'policy', name: 'Require managed device' }]);
      case 'get:/gateway/rules': return reply(data.gateway ? [{
        id: 'gateway', name: 'Device filter', device_posture: `any(device_posture.checks.passed[*] in {"${checkId}"})`,
      }] : [], !data.missingDependencies);
      default: assert.fail(`Unexpected provider request ${config.method} ${path}`);
    }
  };
  return { data, writes, control, posture };
}

function httpResponse(config: InternalAxiosRequestConfig, result: unknown, success: boolean, result_info?: object) {
  return { config, status: 200, statusText: 'OK', headers: {}, data: { result, success, errors: [], messages: [], result_info } };
}

test('device-wide revoke reviews and verifies all active WARP registrations without affecting Browser Extension enrollment', async t => {
  const { control, data, writes } = fixture(t);
  data.deviceRegistrations.push(
    { id: priorityId, device: { id }, user: { email: 'second@example.test' }, registration_type: 'warp' },
    { id: profileId, device: { id }, registration_type: 'browser_extension' },
  );
  data.device.active_registrations = 3;
  const review = await control.previewDeviceAction(id, 'revoke');
  assert.deepEqual(review.registrations.map(registration => registration.id), [registrationId, priorityId]);
  assert.equal(review.registrations[1].user?.email, 'second@example.test');
  assert.deepEqual(writes, []);
  assert.deepEqual(await control.applyDeviceAction(id, 'revoke', review.confirmation), { id });
  assert.deepEqual(writes, [['post', `${devicePath}/revoke`, undefined, undefined]]);
  assert.equal(data.deviceRegistrations.find(registration => registration.id === profileId)?.revoked_at, undefined);
  assert.equal((await control.previewDeviceAction(id, 'revoke')).confirmation, undefined);
});

test('device deletion includes revoked registrations and verifies a removed physical device and registrations', async t => {
  const { control, data, writes } = fixture(t);
  data.deviceRegistrations.push({ id: profileId, device: { id }, registration_type: 'warp', revoked_at: revokedAt });
  data.returnMissingAfterDelete = true;
  const review = await control.previewDeviceAction(id, 'delete');
  assert.deepEqual(review.registrations.map(registration => registration.status), ['active', 'revoked']);
  const revoke = await control.previewDeviceAction(id, 'revoke');
  await assert.rejects(control.applyDeviceAction(id, 'delete', revoke.confirmation), ConflictException);
  await assert.rejects(control.applyDeviceAction(id, 'delete'), BadRequestException);
  assert.deepEqual(writes, []);
  assert.deepEqual(await control.applyDeviceAction(id, 'delete', review.confirmation), { id });
  assert.deepEqual(writes, [['delete', devicePath, undefined, undefined]]);
});

test('device actions block stale, incomplete, or cross-device registration reviews', async t => {
  const { control, data, writes } = fixture(t);
  const review = await control.previewDeviceAction(id, 'delete');
  data.deviceRegistrations.push({ id: priorityId, device: { id }, registration_type: 'warp' });
  await assert.rejects(control.applyDeviceAction(id, 'delete', review.confirmation), /different active registration count/);
  data.device.active_registrations = 2;
  await assert.rejects(control.applyDeviceAction(id, 'delete', review.confirmation), /registrations changed/);
  data.repeatedRegistrationCursor = true;
  await assert.rejects(control.previewDeviceAction(id, 'delete'), /complete registration list/);
  data.repeatedRegistrationCursor = false;
  data.deviceRegistrations[1].device = { id: profileId };
  await assert.rejects(control.previewDeviceAction(id, 'revoke'), /unexpected or duplicate registration/);
  await assert.rejects(control.applyDeviceAction(id, 'unknown'), BadRequestException);
  assert.deepEqual(writes, []);
});

test('device actions do not report success or repeat writes when Cloudflare readback disagrees', async t => {
  const { control, data, writes } = fixture(t);
  data.missingRevocationReadback = true;
  const revoke = await control.previewDeviceAction(id, 'revoke');
  await assert.rejects(control.applyDeviceAction(id, 'revoke', revoke.confirmation), /could not confirm that all reviewed WARP registrations were revoked/);
  const remove = await control.previewDeviceAction(id, 'delete');
  data.keepDeviceRegistrations = true;
  await assert.rejects(control.applyDeviceAction(id, 'delete', remove.confirmation), /could not verify that the device and its registrations were removed/);
  assert.deepEqual(writes.map(write => write.slice(0, 2)), [['post', `${devicePath}/revoke`], ['delete', devicePath]]);
});

test('tag edits merge unrelated live changes, block conflicts, and reserve profile tags', async t => {
  const { control, data, writes } = fixture(t);
  data.device.tags = { team: 'office', remote: 'recent', [tag]: profileId };
  const tags = await control.updateTags(id, { before: { team: 'office' }, after: { team: 'lab' } });
  assert.deepEqual(tags.tags, { team: 'lab', remote: 'recent', [tag]: profileId });
  assert.deepEqual(writes[0], ['patch', devicePath, tags, undefined]);
  await assert.rejects(control.updateTags(id, { before: { team: 'office' }, after: {} }), ConflictException);
  await assert.rejects(control.updateTags(id, { before: {}, after: { [tag]: profileId } }), BadRequestException);
  assert.equal(writes.length, 1);
  data.staleReadback = true;
  await assert.rejects(control.updateTags(id, { before: { team: 'lab' }, after: { team: 'new' } }), BadGatewayException);
});

test('profile assignment reviews precedence and preserves prior targeting, then verifies the match before changing tags', async t => {
  const { control, data, writes } = fixture(t);
  const selection = { type: 'warp', profileId } as const;
  const review = await control.previewAssignment(id, selection);
  assert.deepEqual(review.higherPriority, [{ id: priorityId, name: data.priority.name, precedence: 10 }]);
  assert.equal(review.observedProfile?.id, priorityId);
  assert.equal(review.proposedMatch, `(os.name == "linux") or (device.tags["${tag}"] == "${profileId}")`);
  assert.equal(writes.length, 0);
  data.priority.precedence = 19;
  await assert.rejects(control.assign(id, { ...selection, confirmation: review.confirmation }), ConflictException);
  data.priority.precedence = 10;
  data.failProfileWrite = true;
  await assert.rejects(control.assign(id, { ...selection, confirmation: review.confirmation }), BadGatewayException);
  assert.deepEqual(writes.map(write => write[1]), [profilePath]);
  data.failProfileWrite = false;
  const result = await control.assign(id, { ...selection, confirmation: review.confirmation });
  assert.deepEqual(writes.map(write => write[1]), [profilePath, profilePath, devicePath]);
  assert.deepEqual(result.tags, { team: 'office', [tag]: profileId });
  const reused = await control.previewAssignment(id, selection);
  assert.equal(reused.previousMatch, reused.proposedMatch);
  assert.equal((await control.assign(id, { ...selection, confirmation: reused.confirmation })).tags[tag], profileId);
  const clear = await control.previewAssignment(id, { type: 'warp', profileId: null });
  await control.assign(id, { type: 'warp', profileId: null, confirmation: clear.confirmation });
  assert.deepEqual(data.device.tags, { team: 'office' });
  assert.equal(writes.length, 4);
});

test('profile assignment verifies enrollment type and prevents widening targeting to another tagged device', async t => {
  const { control, data, writes } = fixture(t);
  const selection = { type: 'warp', profileId } as const;
  data.conflictingTag = true;
  await assert.rejects(control.previewAssignment(id, selection), /Another device already carries/);
  data.conflictingTag = false;
  data.registration.registration_type = 'browser_extension';
  await assert.rejects(control.previewAssignment(id, selection), /active registration for the selected client type/);
  assert.deepEqual(writes, []);
});

test('revocation is scoped to one current WARP registration and fails if Cloudflare cannot verify it', async t => {
  const { control, data, writes } = fixture(t);
  const review = await control.previewRevocation(id, registrationId);
  assert.equal(review.user?.email, 'user@example.test');
  assert.equal(review.deviceName, 'Office laptop');
  data.registration.device.id = priorityId;
  await assert.rejects(control.revoke(id, registrationId, review.confirmation), NotFoundException);
  data.registration.device.id = id;
  data.registration.registration_type = 'browser_extension';
  await assert.rejects(control.revoke(id, registrationId, review.confirmation), ConflictException);
  assert.deepEqual(writes, []);
  data.registration.registration_type = 'warp';
  data.missingRevocationReadback = true;
  await assert.rejects(control.revoke(id, registrationId, review.confirmation), BadGatewayException);
  data.missingRevocationReadback = false;
  assert.deepEqual(await control.revoke(id, registrationId, review.confirmation), { revokedAt });
  assert.deepEqual(await control.revoke(id, registrationId, review.confirmation), { revokedAt });
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], ['post', '/devices/registrations/revoke', undefined, { id: registrationId }]);
});

test('posture review checks transitive Access and Gateway references and preserves provider inputs', async t => {
  const { posture, data, writes } = fixture(t);
  const { revision } = await posture.get(checkId);
  const changes = { input: { path: '/new' }, schedule: '10m' };
  const review = await posture.preview(checkId, revision, changes);
  assert.deepEqual(review.references.map(ref => ref.id), ['app', 'group', 'policy', 'gateway']);
  assert.deepEqual(review.rule.input, { path: '/new', operating_system: 'linux', provider_field: { keep: true } });
  data.gateway = false;
  await assert.rejects(posture.update(checkId, revision, changes, review.confirmation), ConflictException);
  data.gateway = true;
  data.missingDependencies = true;
  await assert.rejects(posture.update(checkId, revision, changes, review.confirmation), BadGatewayException);
  data.missingDependencies = false;
  assert.deepEqual(writes, []);
  const result = await posture.update(checkId, revision, changes, review.confirmation);
  assert.equal(result.rule.schedule, '10m');
  assert.notEqual(result.revision, revision);
  assert.equal(writes.length, 1);
  assert.equal((writes[0][2] as { type: string }).type, 'file');
  await assert.rejects(posture.update(checkId, revision, changes, review.confirmation), ConflictException);
});

test('posture save tolerates equivalent durations, fresh provider defaults, and briefly stale reads', async t => {
  const { posture, data, writes } = fixture(t);
  data.postureReadDelay = 1;
  data.savePosture = updated => ({
    ...updated, schedule: '10m0s', expiration: '1h30m0s', input: { ...updated.input, exists: true },
    match: [{ platform: 'linux' }, { platform: 'windows' }],
  });
  const { revision } = await posture.get(checkId);
  const changes = { schedule: '600s', expiration: '1.5h', match: [{ platform: 'windows' }, { platform: 'linux' }] } as const;
  const draft = { ...changes, match: [...changes.match] };
  const review = await posture.preview(checkId, revision, draft);
  const saved = await posture.update(checkId, revision, draft, review.confirmation);
  assert.equal(saved.rule.schedule, '10m0s');
  assert.equal(saved.rule.input?.exists, true);
  assert.deepEqual(saved.rule.input?.provider_field, { keep: true });
  assert.equal(writes.length, 1, 'CloudGate retries reads only');
});

test('posture save names changed settings that are absent or different after Cloudflare accepts the write', async t => {
  const { posture, data, writes } = fixture(t);
  data.savePosture = (updated, previous) => ({ ...updated, schedule: previous.schedule, input: previous.input });
  const { revision } = await posture.get(checkId);
  const changes = { name: 'Renamed check', schedule: '10m', input: { path: '/new' }, removeInput: ['operating_system'] };
  const review = await posture.preview(checkId, revision, changes);
  await assert.rejects(posture.update(checkId, revision, changes, review.confirmation), {
    name: 'BadGatewayException',
    message: 'Cloudflare accepted the update, but its latest response differs for Check interval, Check condition (path), Check condition (operating_system). Reload the check before retrying.',
  });
  assert.equal(data.rule.name, 'Renamed check');
  assert.equal(writes.length, 1, 'CloudGate does not repeat a partially applied write');
});
