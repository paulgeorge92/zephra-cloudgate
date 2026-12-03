import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessPolicy, CloudflareResponse } from '../cloudflare/cloudflare.types';
import type { PrismaService } from '../prisma.service';
import { UserDeletionService } from './user-deletion.service';

function response<T>(result: T): CloudflareResponse<T> {
  return { success: true, result, errors: [], messages: [] };
}

function fixture() {
  const user = { id: 'local', name: 'Alice', email: 'alice@example.test', role: 'MEMBER', cloudflareId: 'cf-member', updatedAt: new Date('2026-11-30') };
  const state = { member: true, role: 'Minimal Account Access', local: true, listFailure: false, membershipFailure: false };
  const calls: string[] = [];
  const policies: CloudflareAccessPolicy[] = [{
    id: 'shared', account_id: 'account', name: 'Operations', decision: 'allow', session_duration: '24h',
    include: [{ email: { email: 'Alice@EXAMPLE.TEST' } }, { email_list: { id: 'email-list' } }],
    exclude: [{ email: { email: 'alice@example.test' } }, { geo: { country_code: 'XX' } }],
    require: [{ email_domain: { domain: 'example.test' } }],
    approval_groups: [{ approvals_needed: 1, email_addresses: [user.email, 'other@example.test'] }],
  }];
  const appPolicy: CloudflareAccessPolicy = {
    id: 'inline', account_id: 'account', name: 'App policy', decision: 'allow', precedence: 3,
    include: [{ email: { email: user.email } }, { email: { email: 'other@example.test' } }],
    approval_groups: [{ email_list_uuid: 'email-list' }],
  };
  let listValues = ['other@example.test', 'Alice@EXAMPLE.TEST'];
  const client = {
    accountId: 'account', accountEmail: 'admin@example.test',
    members: async (page: number) => {
      const members = [{ id: 'other-id', email: 'other@example.test' }, ...(state.member ? [{ id: user.cloudflareId, email: user.email }] : [])];
      return { ...response(members.slice(page - 1, page)), result_info: { page, per_page: 1, total_count: members.length, total_pages: members.length, count: 1 } };
    },
    member: async () => response({ id: user.cloudflareId, email: user.email, policies: [{ permission_groups: [{ id: 'role', name: state.role }] }] }),
    apps: async () => response([{ id: 'app', name: 'Internal Tool' }]),
    policies: async (_page: number, _size: number, appId?: string) => response(appId ? [policies[0], appPolicy] : policies),
    policy: async (_id: string, appId?: string) => response(appId ? appPolicy : policies[0]),
    lists: async () => response([{ id: 'email-list', name: 'Staff', type: 'EMAIL', count: listValues.length }]),
    listItems: async (_id: string, page: number) => ({ ...response(listValues.slice(page - 1, page).map(value => ({ value }))),
      result_info: { page, per_page: 1, total_count: listValues.length, total_pages: listValues.length, count: 1 } }),
    rules: async () => response([{ id: 'gateway', name: 'Gateway staff', identity: 'identity.email in $email-list' }]),
    updatePolicy: async (id: string, update: Partial<CloudflareAccessPolicy>, appId?: string) => {
      calls.push(`policy:${id}`);
      const policy = appId ? appPolicy : policies[0];
      Object.assign(policy, update);
      return response(policy);
    },
    removeListValues: async (_id: string, values: string[]) => {
      calls.push('list');
      if (state.listFailure) return { ...response(null), success: false };
      listValues = listValues.filter(value => !values.includes(value));
      return response(null);
    },
    deleteMember: async (id: string) => {
      assert.equal(id, user.cloudflareId);
      calls.push('member');
      if (state.membershipFailure) return { ...response(null), success: false };
      state.member = false;
      return response(null);
    },
  };
  const prisma = { user: {
    findUnique: async () => state.local ? user : null,
    findFirst: async () => state.local ? user : null,
    deleteMany: async () => { calls.push('local'); state.local = false; return { count: 1 }; },
  } } as unknown as PrismaService;
  const cloudflare = { createUserDeletionClient: async () => client } as unknown as CloudflareService;
  return { service: new UserDeletionService(prisma, cloudflare), user, state, calls, client, policies, appPolicy };
}

test('deletion reviews paginated email matches and cleans policies and lists before membership and local records', async () => {
  const { service, user, calls, policies, appPolicy } = fixture();
  const preview = await service.preview(user.id);
  assert.equal(preview.membership, true);
  assert.deepEqual(preview.lists, [{ id: 'email-list', name: 'Staff' }]);
  assert.deepEqual(preview.policies.map(policy => [policy.name, policy.direct, policy.lists[0]?.name]), [
    ['App policy', true, 'Staff'], ['Gateway staff', false, 'Staff'], ['Operations', true, 'Staff'],
  ]);
  assert.deepEqual(calls, []);

  await service.delete(user.id, preview.confirmation);
  assert.deepEqual(calls, ['policy:shared', 'policy:inline', 'list', 'member', 'local']);
  assert.deepEqual(policies[0].include, [{ email_list: { id: 'email-list' } }]);
  assert.deepEqual(policies[0].exclude, [{ geo: { country_code: 'XX' } }]);
  assert.deepEqual(policies[0].approval_groups, [{ approvals_needed: 1, email_addresses: ['other@example.test'] }]);
  assert.equal(policies[0].session_duration, '24h');
  assert.equal(appPolicy.precedence, 3);
});

test('a stale preview or a policy that cannot be safely rewritten blocks every write', async () => {
  const { service, user, calls, policies } = fixture();
  const before = await service.preview(user.id);
  policies[0].require = [{ email: { email: user.email } }];
  await assert.rejects(service.delete(user.id, before.confirmation), ConflictException);
  const blocked = await service.preview(user.id);
  assert.match(blocked.policies.find(policy => policy.id === 'shared')?.blocker || '', /required email/);
  await assert.rejects(service.delete(user.id, blocked.confirmation), ConflictException);
  assert.deepEqual(calls, []);
});

test('a cleanup or membership failure keeps the local record and a fresh preview supports retry', async () => {
  const { service, user, state, calls } = fixture();
  state.listFailure = true;
  await assert.rejects(service.delete(user.id, (await service.preview(user.id)).confirmation), /Completed policy or list changes remain applied/);
  assert.deepEqual(calls, ['policy:shared', 'policy:inline', 'list']);
  assert.equal(state.local, true);
  state.listFailure = false;
  state.membershipFailure = true;
  await assert.rejects(service.delete(user.id, (await service.preview(user.id)).confirmation), /directory record was kept/i);
  assert.deepEqual(calls.slice(3), ['list', 'member']);
  assert.equal(state.local, true);
  state.membershipFailure = false;
  const retry = await service.preview(user.id);
  assert.deepEqual(retry.policies, []);
  await service.delete(user.id, retry.confirmation);
  assert.deepEqual(calls.slice(5), ['member', 'local']);
});

test('user-only deletion preserves policy and list references even when a policy blocks cleanup', async () => {
  const { service, user, state, calls, policies, client } = fixture();
  policies[0].require = [{ email: { email: user.email } }];
  const initialPolicy = structuredClone(policies[0]);
  const initialLists = await client.listItems('email-list', 2);
  const { confirmation } = await service.preview(user.id);

  await assert.rejects(service.delete(user.id, undefined, 'user-only'), BadRequestException);
  await assert.rejects(service.delete(user.id, confirmation, 'unknown'), BadRequestException);
  state.membershipFailure = true;
  await assert.rejects(service.delete(user.id, confirmation, 'user-only'), BadGatewayException);
  assert.equal(state.local, true);
  state.membershipFailure = false;

  await service.delete(user.id, confirmation, 'user-only');
  assert.deepEqual(calls, ['member', 'member', 'local']);
  assert.deepEqual(policies[0], initialPolicy);
  assert.deepEqual(await client.listItems('email-list', 2), initialLists);
});

test('local administrators and remotely promoted members are protected', async () => {
  const { service, user, state, calls } = fixture();
  const before = await service.preview(user.id);
  state.role = 'Super Administrator - All Privileges';
  await assert.rejects(service.delete(user.id, before.confirmation), ForbiddenException);
  await assert.rejects(service.delete(user.id, before.confirmation, 'user-only'), ForbiddenException);
  state.role = 'Minimal Account Access';
  user.role = 'CLOUDFLARE ADMIN';
  await assert.rejects(service.preview(user.id), ForbiddenException);
  assert.deepEqual(calls, []);
});

test('a failed or incomplete scan never presents a confirmable plan', async () => {
  const { service, user, client, calls } = fixture();
  client.listItems = async (_id, page) => ({ ...response([]), result_info: { page, per_page: 1, total_pages: 2, total_count: 2, count: 0 } });
  await assert.rejects(service.preview(user.id), BadGatewayException);
  assert.deepEqual(calls, []);
});
