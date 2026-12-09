import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { User } from '@prisma/client';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessCondition, CloudflareAccessPolicy, CloudflareMember, CloudflareResponse } from '../cloudflare/cloudflare.types';
import { PrismaService } from '../prisma.service';
import type { UserDeletionList, UserDeletionPolicy, UserDeletionPreview } from '../shared/types';
import { normalizeEmail } from './identity.util';

type Client = Awaited<ReturnType<CloudflareService['createUserDeletionClient']>>;
type MatchingList = UserDeletionList & { values: string[]; remaining: number };
const selectors = ['include', 'exclude', 'require'] as const;
const pageSize = 50;

@Injectable()
export class UserDeletionService {
  private deleting = false;

  constructor(private readonly prisma: PrismaService, private readonly cloudflare: CloudflareService) {}

  async preview(id: string): Promise<UserDeletionPreview> {
    const user = await this.findUser(id);
    const { preview } = await this.scan(await this.client(), user);
    return preview;
  }

  async delete(id: string, confirmation: unknown, mode: unknown = 'cleanup') {
    const user = await this.findUser(id);
    if (typeof confirmation !== 'string' || !/^[a-f0-9]{64}$/.test(confirmation)) {
      throw new BadRequestException('Review and confirm the deletion preview first.');
    }
    if (mode !== 'cleanup' && mode !== 'user-only') throw new BadRequestException('Choose a valid deletion option.');
    if (this.deleting) throw new ConflictException('A user deletion is already running. Try again shortly.');
    this.deleting = true;
    try {
      const client = await this.client();
      const plan = await this.scan(client, user);
      if (plan.preview.confirmation !== confirmation) {
        throw new ConflictException('The deletion impact changed. Refresh the preview and confirm again.');
      }
      const cleanUpReferences = mode === 'cleanup';
      if (cleanUpReferences && plan.preview.policies.some(policy => policy.blocker)) {
        throw new ConflictException('Resolve the policy warnings in Cloudflare, then refresh the deletion preview.');
      }
      const localIdentity = { id, updatedAt: user.updatedAt, email: user.email, role: user.role, cloudflareId: user.cloudflareId };
      await this.assertLocalIdentity(localIdentity);
      let changed = 0;
      try {
        for (const policy of cleanUpReferences ? plan.access.filter(item => item.summary.direct) : []) {
          await this.provider(`update policy “${policy.summary.name}”`, async () => {
            const current = await client.policy(policy.summary.id, policy.appId);
            if (!current.success || !current.result || fingerprint(policyPayload(current.result)) !== fingerprint(policyPayload(policy.original))) {
              throw new ConflictException(`Policy “${policy.summary.name}” changed. Refresh the deletion preview.`);
            }
            if (!(await client.updatePolicy(policy.summary.id, policy.update, policy.appId)).success) throw new Error('Policy update failed');
          });
          changed++;
        }
        for (const list of cleanUpReferences ? plan.lists : []) {
          await this.provider(`remove the email from list “${list.name}”`, async () => {
            if (!(await client.removeListValues(list.id, list.values)).success) throw new Error('List update failed');
          });
          changed++;
        }
        if (changed) {
          const remaining = await this.scan(client, user);
          if (remaining.preview.lists.length || remaining.preview.policies.length || remaining.member?.id !== plan.member?.id) {
            throw new ConflictException('Cloudflare still reports email references or the membership changed. Refresh the preview before retrying.');
          }
        }

        await this.assertLocalIdentity(localIdentity);
        const memberId = plan.member?.id;
        if (memberId) {
          // Refresh the member record immediately before deletion, including roles assigned since preview.
          await this.checkMember(client, memberId, normalizeEmail(user.email));
          await this.provider('remove the Cloudflare account membership', async () => {
            if (!(await client.deleteMember(memberId)).success) throw new Error('Membership deletion failed');
          });
        }
      } catch (error) {
        if (!changed || !(error instanceof HttpException)) throw error;
        throw new HttpException(`${error.message} Completed policy or list changes remain applied. The directory record was kept. Refresh the preview before retrying.`, error.getStatus(), { cause: error });
      }

      try {
        const deleted = await this.prisma.user.deleteMany({ where: localIdentity });
        if (!deleted.count && await this.prisma.user.findUnique({ where: { id } })) {
          throw new Error('Directory identity changed');
        }
      } catch (error) {
        throw new ConflictException('CloudGate could not remove the local directory record. Refresh the preview to see which steps remain.', { cause: error });
      }
    } finally {
      this.deleting = false;
    }
  }

  private client() {
    return this.provider('load the configured Cloudflare account', () => this.cloudflare.createUserDeletionClient());
  }

  private async findUser(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('Directory user not found.');
    if (adminRole(user.role)) throw new ForbiddenException('Cloudflare administrator accounts cannot be deleted.');
    return user;
  }

  private async assertLocalIdentity(identity: Pick<User, 'id' | 'updatedAt' | 'email' | 'role' | 'cloudflareId'>) {
    if (!await this.prisma.user.findFirst({ where: identity, select: { id: true } })) {
      throw new ConflictException('The directory user changed. Refresh the deletion preview before retrying.');
    }
  }

  private async scan(client: Client, user: User) {
    const email = normalizeEmail(user.email);
    if (email === normalizeEmail(client.accountEmail)) {
      throw new ForbiddenException('The Cloudflare account used by CloudGate cannot be deleted.');
    }
    const member = await this.findMember(client, user, email);
    const [lists, reusable, apps, gatewayRules] = await Promise.all([
      this.provider('read Zero Trust lists', () => this.readAll(client.lists)),
      this.provider('read reusable Access policies', () => this.readPages(client.policies)),
      this.provider('read Access applications', () => this.readPages(client.apps)),
      this.provider('read Gateway rules', () => this.readAll(client.rules)),
    ]);
    const matchingLists: MatchingList[] = [];
    for (const list of lists.filter(list => list.type === 'EMAIL')) {
      if (!list.id) throw new BadGatewayException('Cloudflare returned an email list without an ID.');
      const items = await this.provider(`read list “${list.name}”`, () => this.readPages((page, size) => client.listItems(list.id, page, size), list.count));
      if (items.some(item => typeof item.value !== 'string')) throw new BadGatewayException('Cloudflare returned an email list item without a value.');
      const matches = items.filter(item => normalizeEmail(item.value) === email);
      const values = [...new Set(matches.map(item => item.value))].sort();
      if (values.length) matchingLists.push({ id: list.id, name: list.name, values, remaining: items.length - matches.length });
    }
    matchingLists.sort(byId);
    const publicLists = matchingLists.map(({ id, name }) => ({ id, name }));
    const reusableIds = new Set(reusable.map(policy => policy.id));
    const access = reusable.flatMap(policy => accessPlan(policy, email, matchingLists, 'Reusable Access policy'));
    for (const app of apps) {
      const id = app.id || app.uid;
      if (!id) throw new BadGatewayException('Cloudflare returned an Access application without an ID.');
      const attached = await this.provider(`read policies for “${app.name}”`, () => this.readPages((page, size) => client.policies(page, size, id)));
      access.push(...attached.filter(policy => !reusableIds.has(policy.id))
        .flatMap(policy => accessPlan(policy, email, matchingLists, `Access application · ${app.name}`, id)));
    }

    const gateway: UserDeletionPolicy[] = [];
    for (const rule of gatewayRules) {
      const tokens = [...`${rule.identity ?? ''} ${rule.traffic ?? ''}`.matchAll(/"(?:\\.|[^"\\])*"|\$[\w-]+/g)].map(match => match[0]);
      const direct = tokens.some(token => token.startsWith('"') && normalizeEmail(token.slice(1, -1)) === email);
      const linked = publicLists.filter(list => tokens.includes(`$${list.id}`));
      if (direct || linked.length) gateway.push({
        id: rule.id || rule.name, name: rule.name, scope: 'Gateway rule', direct, lists: linked,
        blocker: direct ? 'Remove the direct email condition in Cloudflare before deleting this user.' : undefined,
      });
    }
    const policies = [...access.map(item => item.summary), ...gateway].sort((a, b) => a.scope.localeCompare(b.scope) || byId(a, b));
    const confirmation = fingerprint([client.accountId, normalizeEmail(client.accountEmail), user.id, user.updatedAt, email, member?.id,
      matchingLists, policies, access.filter(item => item.summary.direct).map(item => fingerprint([item.appId, policyPayload(item.original)])).sort()]);
    const preview: UserDeletionPreview = { name: user.name, email, membership: !!member, lists: publicLists, policies, confirmation };
    return { preview, member, lists: matchingLists, access };
  }

  private async findMember(client: Client, user: User, email: string) {
    const members = await this.provider('read Cloudflare account memberships', () => this.readPages(client.members));
    const matches = members.filter(member => member.id === user.cloudflareId || memberEmails(member).includes(email));
    if (!matches.length) {
      if (members.some(member => !member.id || !memberEmails(member).length)) {
        throw new BadGatewayException('Cloudflare returned incomplete membership identities. Refresh the preview before retrying.');
      }
      return undefined;
    }
    if (matches.length > 1 || (user.cloudflareId && matches[0].id !== user.cloudflareId)) {
      throw new ConflictException('Cloudflare membership changed or is ambiguous. Import users and refresh the preview.');
    }
    return this.checkMember(client, matches[0].id, email);
  }

  private async checkMember(client: Client, id: string, email: string) {
    const member = await this.provider('read the current Cloudflare member role', async () => {
      const response = await client.member(id);
      if (!response.success || response.result?.id !== id) throw new Error('Member details are unavailable');
      return response.result;
    });
    const groups = [...(member.roles ?? []), ...(member.policies ?? []).flatMap(policy => policy.permission_groups ?? [])];
    if (groups.some(group => adminRole(group.name || ''))) throw new ForbiddenException('Cloudflare administrator accounts cannot be deleted.');
    if (!groups.length || groups.some(group => !group.name?.trim())) {
      throw new ConflictException('Cloudflare did not provide enough role information to verify that the account is safe to delete.');
    }
    if (!memberEmails(member).includes(email)) {
      throw new ConflictException('The Cloudflare member email changed. Import users and refresh the preview.');
    }
    return member;
  }

  private async provider<T>(action: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException(`Could not ${action}. The CloudGate directory record was kept.`, { cause: error });
    }
  }

  private async readAll<T>(get: () => Promise<CloudflareResponse<T[]>>) {
    const response = await get();
    if (!response.success || !Array.isArray(response.result) ||
        (response.result_info?.total_pages ?? 1) > 1 || (response.result_info?.total_count ?? 0) > response.result.length) {
      throw new Error('Cloudflare result is incomplete');
    }
    return response.result;
  }

  private async readPages<T>(get: (page: number, size: number) => Promise<CloudflareResponse<T[]>>, expected?: number) {
    const items: T[] = [];
    const seen = new Set<string>();
    const ids = new Set<string>();
    for (let page = 1; page <= 1000; page++) {
      const { success, result, result_info: info } = await get(page, pageSize);
      if (!success || !Array.isArray(result) || (info?.page !== undefined && info.page !== page) ||
          (info?.total_count !== undefined && expected !== undefined && info.total_count !== expected)) {
        throw new Error('Cloudflare page is missing or changed');
      }
      expected ??= info?.total_count;
      const key = fingerprint(result);
      if (result.length && seen.has(key)) throw new Error('Cloudflare repeated a page');
      seen.add(key);
      for (const item of result) {
        if (item && typeof item === 'object' && 'id' in item && typeof item.id === 'string') {
          if (ids.has(item.id)) throw new Error('Cloudflare repeated a resource');
          ids.add(item.id);
        }
      }
      items.push(...result);
      const done = info?.total_pages !== undefined ? page >= info.total_pages
        : expected !== undefined ? items.length >= expected : result.length < (info?.per_page || pageSize);
      if (!result.length && info?.total_pages !== undefined && page < info.total_pages) throw new Error('Cloudflare result is incomplete');
      if (done || !result.length) {
        if (expected !== undefined && items.length !== expected) throw new Error('Cloudflare result is incomplete');
        return items;
      }
    }
    throw new Error('Cloudflare pagination did not finish');
  }
}

function adminRole(name: string) {
  return /\b(?:admin(?:istrator)?s?|owner)\b/i.test(name);
}

function memberEmails(member: CloudflareMember) {
  return [member.user?.email, member.email].filter((email): email is string => !!email).map(normalizeEmail);
}

function byId(a: { id: string }, b: { id: string }) {
  return a.id.localeCompare(b.id);
}

function fingerprint(data: unknown): string {
  return createHash('sha256').update(JSON.stringify(data, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  })).digest('hex');
}

function policyPayload(policy: CloudflareAccessPolicy): Partial<CloudflareAccessPolicy> {
  const { name, decision, include, exclude, require, approval_groups, approval_required, connection_rules, isolation_required,
    mfa_config, policy_resolution_account_id, purpose_justification_prompt, purpose_justification_required, session_duration, precedence } = policy;
  return { name, decision, include, exclude, require, approval_groups, approval_required, connection_rules, isolation_required,
    mfa_config, policy_resolution_account_id, purpose_justification_prompt, purpose_justification_required, session_duration, precedence };
}

function accessPlan(policy: CloudflareAccessPolicy, email: string, lists: MatchingList[], scope: string, appId?: string) {
  if (!policy.id || !Array.isArray(policy.include)) throw new BadGatewayException('Cloudflare returned incomplete Access policy details.');
  const emailMatches = (condition: CloudflareAccessCondition) => normalizeEmail(condition.email?.email || '') === email;
  const conditions = selectors.flatMap(key => policy[key] ?? []);
  const approvals = policy.approval_groups ?? [];
  const linked = lists.filter(list => conditions.some(condition => condition.email_list?.id === list.id) || approvals.some(group => group.email_list_uuid === list.id));
  const hasApprovalEmail = (addresses?: string[]) => addresses?.some(address => normalizeEmail(address) === email);
  const direct = conditions.some(emailMatches) || approvals.some(group => hasApprovalEmail(group.email_addresses));
  if (!direct && !linked.length) return [];

  const update = policyPayload(policy);
  for (const selector of selectors) update[selector] = policy[selector]?.filter(condition => !emailMatches(condition));
  update.approval_groups = policy.approval_groups?.map(group => !hasApprovalEmail(group.email_addresses) ? group : {
    ...group, email_addresses: group.email_addresses?.filter(address => normalizeEmail(address) !== email),
  });
  let blocker: string | undefined;
  if (policy.require?.some(emailMatches)) blocker = 'Remove or replace the required email in Cloudflare to avoid broadening the policy.';
  else if (direct && !update.include?.length) blocker = 'Replace the last Include condition in Cloudflare before deleting this user.';
  else if (update.approval_groups?.some((group, index) => {
    const removedApprover = approvals[index].email_addresses !== group.email_addresses;
    const affectedList = linked.find(list => list.id === group.email_list_uuid);
    return (removedApprover || affectedList) && (group.email_addresses?.length ?? 0) + (affectedList?.remaining ?? 0) < (group.approvals_needed ?? 1);
  })) blocker = 'Update the approval group in Cloudflare so it has enough approvers.';

  const summary: UserDeletionPolicy = { id: policy.id, name: policy.name, scope, direct, lists: linked.map(({ id, name }) => ({ id, name })), blocker };
  return [{ summary, original: policy, update, appId }];
}
