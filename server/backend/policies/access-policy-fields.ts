import { BadRequestException } from '@nestjs/common';
import type { AccessPolicyDefinition } from '../shared/types';
import type { CloudflareAccessPolicy } from '../cloudflare/cloudflare.types';
import { accessSelector, selectorParameters, supportsSelectorDecision, validSelectorParameters } from '../shared/access-selectors';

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
  if (!Array.isArray(include) || !include.length) throw new BadRequestException('Add at least one Include rule.');
  validateConditions('Include', include, previous?.include, decision!, previous?.decision);
  validateConditions('Require', require, previous?.require, decision!, previous?.decision);
  validateConditions('Exclude', exclude, previous?.exclude, decision!, previous?.decision);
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

function validateConditions(section: string, value: unknown, previous: unknown[] | undefined, decision: string, previousDecision?: string) {
  if (value !== undefined && !Array.isArray(value)) throw new BadRequestException(`Enter valid ${section} rules.`);
  const protectedRules = (Array.isArray(previous) ? previous : []).filter(condition => !editableCondition(condition)).map(conditionKey);
  const existing = new Set((Array.isArray(previous) ? previous : []).map(conditionKey));
  for (const [index, condition] of (value ?? []).entries()) {
    const key = conditionKey(condition);
    const selector = editableCondition(condition);
    if (!selector) {
      const previousIndex = protectedRules.indexOf(key);
      if (previousIndex < 0) throw new BadRequestException(`Complete ${section} rule ${index + 1} with a supported Cloudflare selector.`);
      protectedRules.splice(previousIndex, 1);
    } else if (!supportsSelectorDecision(selector, decision) && (decision !== previousDecision || !existing.has(key))) {
      throw new BadRequestException(`${selector.label} is unavailable for the selected Access decision.`);
    }
  }
  if (protectedRules.length) throw new BadRequestException(`Keep existing Cloudflare-only ${section} rules. Edit those rules in Cloudflare.`);
}

function editableCondition(condition: unknown) {
  const entries = Object.entries(selectorParameters(condition) ?? {});
  if (entries.length !== 1) return;
  const [[key, parameters]] = entries;
  const selector = accessSelector(key);
  return selector && validSelectorParameters(selector, parameters) ? selector : undefined;
}

function conditionKey(condition: unknown) {
  return JSON.stringify(condition, (_key, value) => {
    const record = selectorParameters(value);
    return record ? Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]])) : value;
  });
}
