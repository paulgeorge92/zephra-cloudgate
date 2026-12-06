import { FIELD_LABELS, loadWirefilterBlocks, stringifyWirefilter, type FirewallField, type WirefilterBlock } from './wirefilter.util';

const profileSelectors = {
  'identity.email': FIELD_LABELS['identity.email'],
  'identity.groups.email': FIELD_LABELS['identity.groups.email'],
  'identity.groups.id': FIELD_LABELS['identity.groups.id'],
  'identity.groups.name': FIELD_LABELS['identity.groups.name'],
  'os.name': 'Operating System',
  'os.version': 'OS Version',
  network: 'Managed Network',
  'identity.saml_attributes': 'SAML Attributes',
  'identity.service_token_uuid': 'Service Token',
};

export const profileTargetingLabels = { ...FIELD_LABELS, ...profileSelectors, 'device.tags': 'Device Tags' };

// Device profile group selectors are scalar, unlike Gateway's array selectors.
export const profileTargetingFields: FirewallField[] = Object.entries(profileSelectors).map(([wf_string, ui_string]) => ({
  wf_string, ui_string, splat: false, operators: ['==', 'in'], deprecated: false, filters: [], actions: [], condition_type: '',
}));

export type ProfileTargetingDraft =
  | { mode: 'visual'; source?: string; blocks: WirefilterBlock[]; edited: boolean }
  | { mode: 'wirefilter'; source?: string };

export function loadProfileTargeting(source?: string): ProfileTargetingDraft {
  const blocks = loadWirefilterBlocks(source ?? '', profileTargetingFields);
  return blocks ? { mode: 'visual', source, blocks, edited: false } : { mode: 'wirefilter', source };
}

export function profileTargetingSource(draft: ProfileTargetingDraft) {
  if (draft.mode === 'wirefilter' || !draft.edited) return draft.source;
  if (draft.blocks.some(block => block.conditions.some(condition => Array.isArray(condition.value) && condition.value.some(value => !value.trim())))) {
    throw new Error('Enter a value in each targeting field or remove the empty field.');
  }
  return stringifyWirefilter(draft.blocks, profileTargetingFields);
}
