import { BadRequestException } from '@nestjs/common';
import type { AccessPolicyDefinition } from '../shared/types';
import type { CloudflareAccessPolicy } from '../cloudflare/cloudflare.types';

const editableFields = ['name', 'decision', 'include', 'require', 'exclude', 'session_duration', 'approval_groups',
  'approval_required', 'purpose_justification_required', 'isolation_required'] as const;

export function mergePolicyDefinition(patch: unknown, previous?: CloudflareAccessPolicy): CloudflareAccessPolicyWriteDefinition {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new BadRequestException('Enter a valid Access policy.');
  const input = patch as Partial<AccessPolicyDefinition>;
  const merged = previous ? policyWriteDefinition(previous) : {};
  for (const field of editableFields) {
    if (Object.hasOwn(input, field)) Object.assign(merged, { [field]: input[field] });
  }
  const { name, decision, include, require, exclude } = merged;
  if (typeof name !== 'string' || !name.trim() || !['allow', 'deny', 'bypass', 'non_identity'].includes(decision ?? '')) {
    throw new BadRequestException('Enter a policy name and choose a Cloudflare Access decision.');
  }
  if (!Array.isArray(include) || !include.length || !validConditions(include) || !validConditions(require) || !validConditions(exclude)) {
    throw new BadRequestException('Add at least one Include rule and complete every Access condition.');
  }
  return { ...merged, name: name.trim(), decision: decision!, include };
}

type CloudflareAccessPolicyWriteDefinition = Pick<CloudflareAccessPolicy, 'name' | 'decision' | 'include'> & Partial<CloudflareAccessPolicy>;

export function policyWriteDefinition(policy: Partial<CloudflareAccessPolicy>): Partial<CloudflareAccessPolicy> {
  const payload: Partial<CloudflareAccessPolicy> = { ...policy };
  for (const field of ['id', 'created_at', 'updated_at', 'app_count', 'account_id', 'reusable', 'precedence'] as const) delete payload[field];
  if (payload.require === null) delete payload.require;
  if (payload.exclude === null) delete payload.exclude;
  return payload;
}

function validConditions(value: unknown) {
  return value === undefined || (Array.isArray(value) && value.every(condition => condition &&
    typeof condition === 'object' && !Array.isArray(condition) && Object.keys(condition).length === 1));
}
