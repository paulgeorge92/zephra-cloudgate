import { BadGatewayException, BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { ConfirmResourceDeletion, ReferencedResourceKind, ResourceDeletionPreview, ResourceDeletionReference, ReusableList } from '../shared/types';
import { CloudflareRequestError, CloudflareService } from './cloudflare.service';
import type { CloudflareAccessApplication, CloudflareAccessGroup, CloudflareAccessPolicy, CloudflareDevicePostureRule, CloudflareGatewayRule, CloudflareResponse, CloudflareZone } from './cloudflare.types';

type Client = Awaited<ReturnType<CloudflareService['createReferenceDeletionClient']>>;
type Zone = Pick<CloudflareZone, 'id' | 'name'>;
type Scoped<T> = { item: T; zone?: Zone };
type ApplicationPolicies = Scoped<CloudflareAccessApplication & { id: string }> & { policies: CloudflareAccessPolicy[] };

@Injectable()
export class ReferenceDeletionService {
  constructor(private readonly cloudflare: CloudflareService) {}

  async preview(kind: ReferencedResourceKind, id: string, expectedAccountId?: string): Promise<ResourceDeletionPreview> {
    const client = await this.client(id);
    if (expectedAccountId !== undefined && client.accountId !== expectedAccountId) {
      throw new ConflictException('The configured Cloudflare account changed. Refresh the list before trying again.');
    }
    return this.scan(client, kind, id);
  }

  async postureReferences(rule: CloudflareDevicePostureRule, accountId: string) {
    const client = await readForEdit('load the configured Cloudflare account', () => this.cloudflare.createReferenceDeletionClient());
    if (client.accountId !== accountId) throw new ConflictException('The configured Cloudflare account changed. Reload the posture check.');
    const scopes = await this.scopes(client, readForEdit);
    const references = await this.resourceReferences(client, { postureRule: rule }, scopes, this.applicationPolicies(client, scopes, readForEdit));
    return sortReferences(references);
  }

  async delete(kind: ReferencedResourceKind, id: string, input?: ConfirmResourceDeletion) {
    if (typeof input?.confirmation !== 'string' || !/^[a-f0-9]{64}$/.test(input.confirmation)) {
      throw new BadRequestException('Check dependencies and confirm the current deletion preview.');
    }
    const client = await this.client(id);
    const current = await this.scan(client, kind, id);
    if (current.references.length || current.blocker) {
      throw new ConflictException(current.blocker || 'This resource is still in use. Resolve the references before deleting it.');
    }
    if (current.confirmation !== input.confirmation || client.accountId !== await this.cloudflare.getConfiguredAccountId()) {
      throw new ConflictException('The resource or Cloudflare account changed. Check dependencies again before deleting it.');
    }
    try {
      const response = await client.remove(kind, id);
      const result = response.result;
      if (!response.success || (result && typeof result === 'object' && 'id' in result && result.id !== id)) {
        throw new Error('Cloudflare did not verify deletion');
      }
    } catch (error) {
      if (error instanceof CloudflareRequestError && (error.status === 400 || error.status === 409)) {
        throw new ConflictException('Cloudflare rejected deletion. Check dependencies again and review the resource in Cloudflare.');
      }
      throw new BadGatewayException('Cloudflare could not confirm deletion. Check the resource before retrying.', { cause: error });
    }
  }

  private async client(id: string) {
    if (!/^[\w-]{1,64}$/.test(id)) throw new BadRequestException('Choose a valid Cloudflare resource.');
    return read('load the configured Cloudflare account', () => this.cloudflare.createReferenceDeletionClient());
  }

  private async scan(client: Client, kind: ReferencedResourceKind, id: string): Promise<ResourceDeletionPreview> {
    const target = await read('read the selected Cloudflare resource', async () => {
      try {
        const { success, result } = await client.resource(kind, id);
        if (success && !result) throw new NotFoundException('The Cloudflare resource no longer exists.');
        if (!success || result?.id !== id || !result.name?.trim()) throw new Error('Unexpected Cloudflare resource');
        return result;
      } catch (error) {
        if (error instanceof CloudflareRequestError && error.status === 404) throw new NotFoundException('The Cloudflare resource no longer exists.');
        throw error;
      }
    });
    const scopes = await this.scopes(client);
    const applicationScan = this.applicationPolicies(client, scopes);
    let references: ResourceDeletionReference[];
    let blocker: string | undefined;
    if (kind === 'policy') {
      const apps = (await applicationScan).filter(app => app.policies.some(policy => policy.id === id));
      references = apps.map(({ item, zone }) => reference('access-app', item, zone));
      const reported = (target as CloudflareAccessPolicy).app_count;
      if (reported !== undefined && reported !== null && (!Number.isSafeInteger(reported) || reported < 0 ||
          reported > new Set(apps.map(app => app.item.id)).size)) {
        blocker = 'Cloudflare reports application links that CloudGate could not verify. Review the linked applications in Cloudflare.';
      }
    } else {
      references = await this.resourceReferences(client, { list: target as ReusableList }, scopes, applicationScan);
    }
    sortReferences(references);
    const confirmation = references.length || blocker ? undefined : resourceConfirmation(client.accountId, kind, target);
    return { id, name: target.name, references, blocker, confirmation };
  }

  private async scopes(client: Client, readScope = read) {
    return readScope('read the configured account’s DNS zones', async () => {
      const zones = await client.zones();
      if (zones.some(zone => zone.account?.id !== client.accountId)) throw new Error('Unexpected zone account');
      return [undefined, ...zones];
    });
  }

  private async applicationPolicies(client: Client, scopes: (Zone | undefined)[], readScope = read) {
    const pages = await batches(scopes, async zone => {
      const apps = await readScope(`read Access applications${scopeLabel(zone)}`, () => client.applications(zone?.id));
      return apps.filter(app => app.type !== 'bookmark').map(item => ({ item, zone }));
    });
    return batches(pages.flat(), async ({ item, zone }): Promise<ApplicationPolicies> => ({
      item, zone,
      policies: await readScope(`read policies for ${item.name}${scopeLabel(zone)}`, async () => {
        const policies = await client.applicationPolicies(item.id, zone?.id);
        // Compare the app's embedded links with the dedicated policy inventory.
        if (item.policies?.some(link => !policies.some(policy => policy.id === link.id))) throw new Error('Inconsistent application policy inventory');
        return policies;
      }),
    }));
  }

  private async resourceReferences(client: Client, target: { list: ReusableList } | { postureRule: CloudflareDevicePostureRule }, scopes: (Zone | undefined)[], applicationScan: Promise<ApplicationPolicies[]>) {
    const list = 'list' in target ? target.list : undefined;
    const readScope = list ? read : readForEdit;
    const matchesList = (item: CloudflareAccessGroup | CloudflareAccessPolicy) => !!list && directListReference(item, list.id);
    const [apps, reusable, groups, rules, posture, mfa] = await Promise.all([
      applicationScan,
      readScope('read reusable Access policies', () => client.policies()),
      batches(scopes, async zone => {
        const items = await readScope(`read Access groups${scopeLabel(zone)}`, () => client.groups(zone?.id));
        return items.map(item => ({ item, zone }));
      }).then(results => results.flat()),
      readScope('read Gateway rules', async () => allGatewayRules(await client.gatewayRules())),
      list?.type === 'SERIAL' || list?.type === 'DEVICE'
        ? read('read device posture checks', async () => (await client.postureRules()).filter(rule => postureUsesList(rule, list)))
        : Promise.resolve<CloudflareDevicePostureRule[]>([]),
      list?.type === 'AAGUID' ? read('read the organization’s Access MFA settings', async () => {
        const { success, result } = await client.accessOrganization();
        if (!success || !result) throw new Error('Incomplete Access organization settings');
        const listId = result.mfa_config?.required_aaguids;
        if (listId != null && typeof listId !== 'string') throw new Error('Invalid Access MFA list reference');
        return listId?.toLowerCase() === list.id.toLowerCase()
          ? [reference('access-mfa', { id: client.accountId, name: result.name ? `${result.name} Access MFA` : 'Organization Access MFA' })] : [];
      }) : [],
    ]);
    return readScope(list ? 'verify where the list is used' : 'verify where the posture check is used', async () => {
      const relatedPosture = 'postureRule' in target ? [target.postureRule] : posture;
      const postureNames = new Map(relatedPosture.map(rule => [rule.id.toLowerCase(), rule.name || rule.id] as const));
      const postureLinks = (item: CloudflareAccessPolicy | CloudflareAccessGroup) => rulesFor(item).flatMap(rule => {
        const check = rule.device_posture;
        const name = check && (!check.account_id || check.account_id === client.accountId) && postureNames.get(check.integration_uid?.toLowerCase());
        return name ? [name] : [];
      });
      const affected = affectedGroups(groups, item => matchesList(item) || postureLinks(item).length > 0);
      const affectedNames = new Map(affected.map(({ item }) => [item.id, item.name]));
      const byId = new Map(reusable.map(policy => [policy.id, policy]));
      const related = (item: CloudflareAccessPolicy | CloudflareAccessGroup) => [...relatedGroups(item, affectedNames), ...postureLinks(item)];
      const references = [
        ...mfa,
        ...posture.map(check => reference('device-posture', check)),
        ...affected.map(({ item, zone }) => reference('access-group', item, zone, related(item))),
      ];
      const reusableLinks = new Map<string, string>();
      for (const policy of reusable) {
        const via = related(policy);
        if (!matchesList(policy) && !via.length) continue;
        reusableLinks.set(policy.id, policy.name);
        references.push(reference('access-policy', policy, undefined, via));
      }
      for (const { item, zone, policies } of apps) {
        const via: string[] = [];
        for (const policy of policies) {
          const known = byId.get(policy.id);
          if (known && reusableLinks.has(policy.id)) {
            via.push(known.name);
            continue;
          }
          if (known && policy.include == null) continue;
          if (!Array.isArray(policy.include)) throw new Error('Incomplete application policy');
          const dependencies = related(policy);
          if (!matchesList(policy) && !dependencies.length) continue;
          const name = known?.name ?? policy.name;
          via.push(name);
          references.push({ ...reference('access-policy', { id: policy.id, name }, zone, dependencies), application: item.name });
        }
        if (via.length) references.push(reference('access-app', item, zone, via));
      }
      for (const rule of rules) {
        const expressions = [rule.traffic, rule.identity, rule.device_posture].map(wirefilterReferences);
        const postureValues = expressions.flatMap(({ postureValues }) => postureValues);
        const via = postureValues.flatMap(checkId => postureNames.get(checkId) ?? []);
        if (via.length || (list && (postureValues.includes(list.id.toLowerCase()) || expressions.some(({ lists }) => lists.includes(list.id.toLowerCase()))))) {
          references.push(reference('gateway-rule', rule, undefined, via));
        }
      }
      return references;
    });
  }
}

function sortReferences(references: ResourceDeletionReference[]) {
  return references.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name) ||
    a.id.localeCompare(b.id) || (a.zoneId ?? '').localeCompare(b.zoneId ?? '') || (a.application ?? '').localeCompare(b.application ?? ''));
}

function readForEdit<T>(description: string, job: () => Promise<T>) {
  return read(description, job, 'Saving is blocked until policy references can be verified.');
}

async function read<T>(description: string, job: () => Promise<T>, guidance = 'Deletion is blocked until dependencies can be verified.'): Promise<T> {
  try {
    return await job();
  } catch (error) {
    if (error instanceof NotFoundException) throw error;
    throw new BadGatewayException(`CloudGate could not ${description}. ${guidance}`, { cause: error });
  }
}

async function batches<T, R>(inputs: readonly T[], operation: (input: T) => Promise<R>) {
  const results: R[] = [];
  for (let start = 0; start < inputs.length; start += 8) {
    results.push(...await Promise.all(inputs.slice(start, start + 8).map(operation)));
  }
  return results;
}

function scopeLabel(zone?: Zone) {
  return zone ? ` in ${zone.name}` : '';
}

function rulesFor(item: CloudflareAccessPolicy | CloudflareAccessGroup) {
  if (!Array.isArray(item.include) || (item.require != null && !Array.isArray(item.require)) ||
      (item.exclude != null && !Array.isArray(item.exclude))) throw new Error('Incomplete Access conditions');
  return [...item.include, ...(item.require ?? []), ...(item.exclude ?? [])];
}

function directListReference(item: CloudflareAccessGroup | CloudflareAccessPolicy, id: string) {
  return rulesFor(item).some(rule => rule.email_list?.id === id || rule.ip_list?.id === id) ||
    ('approval_groups' in item && item.approval_groups?.some(group => group.email_list_uuid === id));
}

function affectedGroups(groups: Scoped<CloudflareAccessGroup>[], directlyAffected: (group: CloudflareAccessGroup) => boolean) {
  const references = new Map<string, Scoped<CloudflareAccessGroup>[]>();
  for (const group of groups) {
    for (const rule of rulesFor(group.item)) {
      if (!rule.group?.id) continue;
      const parents = references.get(rule.group.id) ?? [];
      parents.push(group);
      references.set(rule.group.id, parents);
    }
  }
  const affected = new Set(groups.filter(group => directlyAffected(group.item)));
  for (const group of affected) {
    for (const parent of references.get(group.item.id) ?? []) affected.add(parent);
  }
  return [...affected];
}

function relatedGroups(item: CloudflareAccessGroup | CloudflareAccessPolicy, affectedNames: Map<string, string>) {
  return rulesFor(item).flatMap(rule => {
    const name = rule.group && affectedNames.get(rule.group.id);
    return name ? [name] : [];
  });
}

function allGatewayRules(response: CloudflareResponse<CloudflareGatewayRule[]>): (CloudflareGatewayRule & { id: string })[] {
  const { success, result, result_info: info } = response;
  if (!success || !Array.isArray(result) || (info?.total_pages ?? 1) > 1 ||
      (info?.total_count !== undefined && info.total_count !== result.length) || result.some(rule => !rule.id)) {
    throw new Error('Incomplete Gateway rule inventory');
  }
  return (result as (CloudflareGatewayRule & { id: string })[]).filter(rule => !rule.deleted_at);
}

function postureUsesList(rule: CloudflareDevicePostureRule, list: ReusableList) {
  if (rule.type !== (list.type === 'SERIAL' ? 'serial_number' : 'unique_client_id')) return false;
  const id: unknown = rule.input?.id;
  if (typeof id !== 'string' || !id) throw new Error('Incomplete posture check input');
  return id.toLowerCase() === list.id.toLowerCase();
}

function wirefilterReferences(expression: string | undefined) {
  if (expression == null) return { lists: [], postureValues: [] };
  if (typeof expression !== 'string') throw new Error('Unreadable Gateway expression');
  // Match only full list tokens outside regular and raw Wirefilter string literals.
  const tokens = [...expression.matchAll(/r(#+)"[\s\S]*?"\1|r"[^"]*"|"(?:\\[\s\S]|[^"\\])*"|\$([\w-]+)/g)];
  const lists = tokens.flatMap(match => match[2]?.toLowerCase() ?? []);
  const postureValues = /\bdevice_posture\.checks\./.test(expression) ? tokens.flatMap(match =>
    /^"\$?([\w-]+)"$/.exec(match[0])?.[1].toLowerCase() ?? []) : [];
  return { lists, postureValues };
}

function reference(type: ResourceDeletionReference['type'], item: { id: string; name: string }, zone?: Zone, via: string[] = []): ResourceDeletionReference {
  return { id: item.id, name: item.name || item.id, type, ...(zone && { zoneId: zone.id, zoneName: zone.name }),
    ...(via.length && { via: [...new Set(via)].sort() }) };
}

function resourceConfirmation(accountId: string, kind: ReferencedResourceKind, target: object) {
  const stable = JSON.stringify([accountId, kind, target], (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return createHash('sha256').update(stable).digest('hex');
}
