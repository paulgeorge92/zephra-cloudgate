export type SelectorSource = 'identityProviders' | 'posture' | 'accessGroups' | 'ipLists' | 'emailLists' | 'serviceTokens';

export interface SelectorField {
  key: string;
  label: string;
  placeholder?: string;
  optional?: boolean;
  source?: SelectorSource;
  providerType?: string;
  preserveWhitespace?: boolean;
  choices?: readonly string[];
  format?: 'email' | 'identifier' | 'account' | 'country' | 'https';
}

interface AccessSelector {
  label: string;
  fields: readonly SelectorField[];
  decisions?: readonly string[];
  hint?: string;
}

const provider = (providerType?: string): SelectorField => ({
  key: 'identity_provider_id', label: 'Identity provider', source: 'identityProviders', providerType,
});

export const accessSelectors = {
  everyone: { label: 'Everyone', fields: [], hint: 'Matches everyone' },
  email: { label: 'Email', fields: [{ key: 'email', label: 'Email address', placeholder: 'user@example.com', format: 'email' }] },
  email_domain: { label: 'Email domain', fields: [{ key: 'domain', label: 'Domain', placeholder: 'example.com' }] },
  ip: { label: 'IP / CIDR', fields: [{ key: 'ip', label: 'IP address or CIDR', placeholder: '203.0.113.0/24' }] },
  ip_list: { label: 'IP list', fields: [{ key: 'id', label: 'IP list', source: 'ipLists' }] },
  email_list: { label: 'Email list', fields: [{ key: 'id', label: 'Email list', source: 'emailLists' }] },
  group: { label: 'Access group', fields: [{ key: 'id', label: 'Access group', source: 'accessGroups' }] },
  login_method: { label: 'Login method', fields: [{ key: 'id', label: 'Login method', source: 'identityProviders' }] },
  device_posture: { label: 'Device posture', fields: [
    { key: 'integration_uid', label: 'Posture check', source: 'posture' },
    { key: 'account_id', label: 'Posture account ID', optional: true, format: 'account', placeholder: 'Current account' },
  ] },
  auth_method: { label: 'Authentication method', fields: [{ key: 'auth_method', label: 'Authentication method', placeholder: 'mfa, hwk, or otp' }] },
  auth_context: { label: 'Entra authentication context', fields: [provider('azureAD'),
    { key: 'id', label: 'Authentication context ID' }, { key: 'ac_id', label: 'Entra context reference', placeholder: 'c1' },
  ] },
  azureAD: { label: 'Microsoft Entra group', fields: [provider('azureAD'), { key: 'id', label: 'Group ID', format: 'identifier' }] },
  okta: { label: 'Okta group', fields: [provider('okta'), { key: 'name', label: 'Group name' }] },
  gsuite: { label: 'Google Workspace group', fields: [provider('google-apps'), { key: 'email', label: 'Group email', format: 'email' }] },
  'github-organization': { label: 'GitHub organization or team', fields: [provider('github'),
    { key: 'name', label: 'Organization name' }, { key: 'team', label: 'Team name', optional: true },
  ] },
  saml: { label: 'SAML attribute', fields: [provider('saml'), { key: 'attribute_name', label: 'Attribute name' },
    { key: 'attribute_value', label: 'Attribute value', preserveWhitespace: true },
  ] },
  oidc: { label: 'OIDC claim', fields: [provider('oidc'), { key: 'claim_name', label: 'Claim name' }, { key: 'claim_value', label: 'Claim value', preserveWhitespace: true }] },
  geo: { label: 'Country', fields: [{ key: 'country_code', label: 'Two-letter country code', placeholder: 'IN', format: 'country' }] },
  cloudflare_account_member: { label: 'Cloudflare account member', fields: [
    { key: 'account_id', label: 'Cloudflare account ID', optional: true, placeholder: 'Current account', format: 'account' },
  ] },
  certificate: { label: 'Valid client certificate', fields: [], hint: 'Matches any valid client certificate' },
  common_name: { label: 'Certificate common name', fields: [{ key: 'common_name', label: 'Common name' }] },
  any_valid_service_token: { label: 'Any valid service token', fields: [], hint: 'Matches any valid Access service token' },
  service_token: { label: 'Service token', fields: [{ key: 'token_id', label: 'Service token', source: 'serviceTokens' }] },
  service_token_tag: { label: 'Service token tag', decisions: ['non_identity'], fields: [
    { key: 'key', label: 'Tag key' }, { key: 'value', label: 'Tag value', preserveWhitespace: true },
  ] },
  linked_app_token: { label: 'Linked application token', decisions: ['bypass', 'non_identity'], fields: [
    { key: 'app_uid', label: 'Access OIDC SaaS app ID', format: 'identifier' },
  ] },
  user_risk_score: { label: 'User risk score', fields: [
    { key: 'user_risk_score', label: 'Risk levels', choices: ['low', 'medium', 'high', 'unscored'] },
  ] },
  external_evaluation: { label: 'External evaluation', decisions: ['allow', 'deny'], fields: [
    { key: 'evaluate_url', label: 'Evaluation URL', format: 'https' }, { key: 'keys_url', label: 'Public keys URL', format: 'https' },
  ] },
} satisfies Record<string, AccessSelector>;

export type AccessSelectorKey = keyof typeof accessSelectors;
export const accessSelectorKeys = Object.keys(accessSelectors) as AccessSelectorKey[];

export function accessSelector(key: string): AccessSelector | undefined {
  return Object.hasOwn(accessSelectors, key) ? accessSelectors[key as AccessSelectorKey] : undefined;
}

export function selectorParameters(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function supportsSelectorDecision(selector: AccessSelector, decision: string) {
  return !selector.decisions || selector.decisions.includes(decision);
}

export function validSelectorParameters(selector: AccessSelector, parameters: unknown) {
  const entries = selectorParameters(parameters);
  return !!entries && Object.keys(entries).every(key => selector.fields.some(field => field.key === key)) &&
    selector.fields.every(field => {
      const value = entries[field.key];
      if (value === undefined && field.optional) return true;
      if (field.choices) return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length &&
        value.every(choice => typeof choice === 'string' && field.choices?.includes(choice));
      if (typeof value !== 'string' || !(field.preserveWhitespace ? value : value.trim())) return false;
      if (field.source || field.format === 'identifier') return /^[\w-]{1,64}$/.test(value);
      if (field.format === 'account') return /^[a-f\d]{32}$/i.test(value);
      if (field.format === 'country') return /^[a-z]{2}$/i.test(value);
      if (field.format === 'email') return /^[^\s@]+@[^\s@]+$/.test(value);
      if (field.format === 'https') {
        try {
          const url = new URL(value);
          return url.protocol === 'https:' && !url.username && !url.password;
        } catch { return false; }
      }
      return true;
    });
}
