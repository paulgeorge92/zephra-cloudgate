import type { CloudflareAccessCondition, CloudflareAccessPolicy } from '../cloudflare/cloudflare.types';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import { mailAddress } from './mail-address';

type Match = boolean | undefined;
type Rule = { match(email: string): Match; emails?: ReadonlySet<string>; explicit?(email: string): boolean };
type Conditions = Pick<CloudflareAccessPolicy, 'include' | 'require' | 'exclude'>;
type Compiled = { match(email: string): Match; explicit(email: string): boolean; emails: Set<string> };

const unknown: Rule = { match: () => undefined };
const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

export class AccessGrantRules {
  private readonly groups = new Map<string, ReturnType<CloudflareService['getAccessGrantGroup']>>();
  private readonly lists = new Map<string, Promise<ReadonlySet<string>>>();

  constructor(private readonly cloudflare: Pick<CloudflareService, 'getAccessGrantGroup' | 'getAccessGrantEmailList'>) {}

  async newlyAllowed(before: CloudflareAccessPolicy[], after: CloudflareAccessPolicy[]) {
    if (before.length && JSON.stringify(before) === JSON.stringify(after)) return [];
    const [previous, next] = await Promise.all([this.compile(before), this.compile(after)]);
    const candidates = new Set(next.filter(policy => policy.decision === 'allow').flatMap(policy => [...policy.emails]));
    return [...candidates].filter(email => decision(previous, email) === 'denied' && decision(next, email) === 'explicit');
  }

  async recipientDecision(policies: CloudflareAccessPolicy[], email: string) {
    return decision(await this.compile(policies), email);
  }

  private async compile(policies: CloudflareAccessPolicy[]) {
    const ordered = [...policies].sort((a, b) => priority(a.decision) - priority(b.decision) ||
      (a.precedence ?? Number.MAX_SAFE_INTEGER) - (b.precedence ?? Number.MAX_SAFE_INTEGER));
    return Promise.all(ordered.map(async policy => ({
      ...await this.conditions(policy, []),
      decision: policy.decision,
      conditionalApproval: !!(policy.approval_required || policy.purpose_justification_required || (policy.mfa_config && !policy.mfa_config.mfa_disabled)),
    })));
  }

  private async conditions(conditions: Conditions, ancestry: string[]): Promise<Compiled> {
    const [include, require, exclude] = await Promise.all([
      Array.isArray(conditions.include) && conditions.include.length ? this.rules(conditions.include, ancestry) : [unknown],
      this.rules(conditions.require ?? [], ancestry),
      this.rules(conditions.exclude ?? [], ancestry),
    ]);
    const emails = new Set(include.flatMap(rule => [...(rule.emails ?? [])]));
    return {
      emails,
      explicit: email => include.some(rule => rule.explicit?.(email) ?? (rule.emails?.has(email) && rule.match(email) === true)),
      match: email => all([
        any(include.map(rule => rule.match(email))),
        all(require.map(rule => rule.match(email))),
        negate(any(exclude.map(rule => rule.match(email)))),
      ]),
    };
  }

  private rules(rules: CloudflareAccessCondition[], ancestry: string[]) {
    return Array.isArray(rules) ? Promise.all(rules.map(rule => this.rule(rule, ancestry))) : [unknown];
  }

  private async rule(rule: CloudflareAccessCondition, ancestry: string[]): Promise<Rule> {
    if (!rule || typeof rule !== 'object' || Object.keys(rule).length !== 1) return unknown;
    if (rule.everyone) return { match: () => true };
    if (rule.email_domain?.domain) {
      const domain = mailAddress('access@' + String(rule.email_domain.domain).trim().replace(/^@/, ''))?.split('@')[1];
      if (!domain) return unknown;
      return { match: email => email.split('@')[1] === domain };
    }
    if (rule.email) {
      const email = mailAddress(rule.email.email);
      return email ? exact(new Set([email])) : unknown;
    }
    try {
      if (validId(rule.email_list?.id)) {
        const { id } = rule.email_list;
        const list = this.lists.get(id) ?? this.cloudflare.getAccessGrantEmailList(id).then(items => {
          const emails = items.map(mailAddress);
          if (!emails.every((email): email is string => !!email)) throw new Error('Invalid email list item.');
          return new Set(emails);
        });
        this.lists.set(id, list);
        return exact(await list);
      }
      if (validId(rule.group?.id)) {
        const { id } = rule.group;
        if (ancestry.length >= 12 || ancestry.includes(id)) return unknown;
        const group = this.groups.get(id) ?? this.cloudflare.getAccessGrantGroup(id);
        this.groups.set(id, group);
        const child = await this.conditions(await group, [...ancestry, id]);
        return { emails: child.emails, match: child.match, explicit: email => child.match(email) === true && child.explicit(email) };
      }
    } catch {
      return unknown;
    }
    return unknown;
  }
}

function exact(emails: ReadonlySet<string>): Rule {
  return { emails, match: email => emails.has(email) };
}

function any(values: Match[]): Match {
  return values.includes(true) ? true : values.includes(undefined) ? undefined : false;
}

function all(values: Match[]): Match {
  return values.includes(false) ? false : values.includes(undefined) ? undefined : true;
}

function negate(value: Match): Match {
  return value === undefined ? undefined : !value;
}

function priority(decision: string) {
  return ['bypass', 'non_identity', 'service_auth'].includes(decision) ? 0 : 1;
}

function decision(policies: (Compiled & { decision: string; conditionalApproval: boolean })[], email: string) {
  for (const policy of policies) {
    const match = policy.match(email);
    if (match === false) continue;
    if (match !== true || policy.conditionalApproval) return 'unknown';
    if (policy.decision === 'deny' || policy.decision === 'block') return 'denied';
    if (policy.decision === 'allow') return policy.explicit(email) ? 'explicit' : 'broad';
    return 'unknown';
  }
  return 'denied';
}
