import { BadGatewayException, BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { CloudflareRequestError, type CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication, CloudflareAccessPolicyWrite } from '../cloudflare/cloudflare.types';
import type { ApplicationPolicySet, ApplicationPolicySettings } from '../shared/types';
import { mergePolicyDefinition, policyWriteDefinition } from '../policies/access-policy-fields';

export async function readApplicationPolicySettings(cloudflare: CloudflareService, id: string) {
  assertPolicyId(id);
  const policies = await cloudflare.getAccessApplicationPolicies(id).catch((error) => {
    throw new BadGatewayException('CloudGate could not read the Access policies for this application.', { cause: error });
  });
  const ordered = sortPolicies(policies);
  const reusableIds = ordered.some(policy => policy.reusable === undefined && policy.app_count === undefined && !!policy.include)
    ? new Set(await cloudflare.getAllAccessPolicies().then(list => list.map(policy => policy.id)).catch((error) => {
      throw new BadGatewayException('CloudGate could not verify which Access policies are reusable.', { cause: error });
    })) : new Set<string>();
  const resolved = ordered.map(policy => ({
    ...policy, reusable: policy.reusable ?? (reusableIds.has(policy.id) || policy.app_count !== undefined || !policy.include),
  }));
  const mode = resolved.length ? resolved[0].reusable ? 'reusable' : 'inline' : 'none';
  if (resolved.some(policy => policy.reusable !== (mode === 'reusable'))) {
    throw new ConflictException('Review this application’s mixed policy associations in Cloudflare before editing them here.');
  }
  const revision = createHash('sha256').update(policyJson(resolved)).digest('hex');
  return { mode, revision, policies: resolved } satisfies ApplicationPolicySettings;
}

export async function preparePolicySet(cloudflare: CloudflareService, input: ApplicationPolicySet, appId?: string) {
  if (input?.mode !== 'reusable' && input?.mode !== 'inline') throw new BadRequestException('Choose reusable or app-only policies.');
  const previous = appId ? await readApplicationPolicySettings(cloudflare, appId) : undefined;
  if (input.revision !== undefined && input.revision !== previous?.revision) {
    throw new ConflictException('The attached policies changed. Reload the application before saving.');
  }
  if (previous && previous.mode !== 'none' && previous.mode !== input.mode && input.confirmModeChange !== true) {
    throw new BadRequestException('Confirm switching the policy type. This replaces the current policy attachments.');
  }
  const byId = new Map(previous?.policies.map(policy => [policy.id, policy]));
  if (input.mode === 'reusable') {
    if (!Array.isArray(input.policyIds)) throw new BadRequestException('Select valid reusable policies.');
    const ids = input.policyIds.map(assertPolicyId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Each reusable policy can be attached once.');
    const policies = await Promise.all(ids.map(async (id, index) => {
      const existing = byId.get(id);
      if (!existing?.reusable) await requireReusablePolicy(cloudflare, id);
      return { id, ...(existing?.reusable && existing.account_id && { account_id: existing.account_id }), precedence: index + 1 };
    }));
    return { mode: input.mode, policies, previous };
  }
  if (!Array.isArray(input.policies)) throw new BadRequestException('Enter valid app-only policies.');
  const retained = new Set<string>();
  const policies = input.policies.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new BadRequestException('Enter a valid app-only policy.');
    const id = item.id === undefined ? undefined : assertPolicyId(item.id);
    const existing = id ? byId.get(id) : undefined;
    if (id && (!existing || existing.reusable || retained.has(id))) {
      throw new BadRequestException('Select each existing app-only policy once for this application.');
    }
    if (id) retained.add(id);
    return { ...mergePolicyDefinition(item.definition ?? {}, existing), ...(id && { id }), precedence: index + 1 };
  });
  return { mode: input.mode, policies, previous };
}

export async function requireReusablePolicy(cloudflare: CloudflareService, value: unknown) {
  const id = assertPolicyId(value);
  const response = await cloudflare.getAccessPolicy(id).catch(error => {
    if (error instanceof CloudflareRequestError && error.status === 404) {
      throw new BadRequestException('The selected Access policy no longer exists. Choose another policy.');
    }
    throw new BadGatewayException('CloudGate could not verify the selected Access policy with Cloudflare. Try again.', { cause: error });
  });
  if (!response.success) throw new BadGatewayException('CloudGate could not verify the selected Access policy with Cloudflare. Try again.');
  if (!response.result) throw new BadRequestException('The selected Access policy no longer exists. Choose another policy.');
  if (response.result.id !== id) throw new BadGatewayException('Cloudflare returned a different Access policy. Refresh the policy list and try again.');
  return id;
}

export function policyWriteList(policies: CloudflareAccessApplication['policies']): CloudflareAccessPolicyWrite[] | undefined {
  return policies?.map(policy => {
    const { id, precedence, account_id } = policy;
    if ('include' in policy && policy.reusable !== true && policy.app_count === undefined) {
      return { ...policyWriteDefinition(policy), name: policy.name, decision: policy.decision, include: policy.include, id, precedence };
    }
    return { id, ...(account_id && { account_id }), ...(precedence !== undefined && { precedence }) };
  });
}

export function sortPolicies<T extends { precedence?: number }>(policies: readonly T[]) {
  return [...policies].sort((a, b) => (a.precedence ?? Number.MAX_SAFE_INTEGER) - (b.precedence ?? Number.MAX_SAFE_INTEGER));
}

export function policyJson(value: unknown) {
  return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
}

function assertPolicyId(id: unknown) {
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) throw new BadRequestException('Choose a valid Cloudflare Access policy or application.');
  return id;
}
