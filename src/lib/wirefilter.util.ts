import firewallConfig from './firewall-config.json';
import { parseWirefilter, sameWirefilterTokens, type WirefilterExpression } from './wirefilter-syntax';

export interface FirewallField {
  ui_string: string;
  wf_string: string;
  filters: string[];
  splat: boolean;
  wf_splat?: string;
  operators: string[];
  actions: string[];
  condition_type: 'traffic' | 'identity' | '';
  deprecated: boolean;
  wf_string_neg?: string;
  values?: string[];
}

export interface FirewallOperator {
  ui_string: string;
  wf_string: string;
  neg: boolean;
  rhs_set: boolean;
  rhs_list: boolean;
  rhs_regex: boolean;
  deprecated: boolean;
}

export interface FirewallAction {
  ui_string: string;
  wf_string: string;
  deprecated: boolean;
  color: string;
  filters?: string[];
}

export interface FirewallFieldType {
  ui_string: string;
  field_type: string;
}

const CONFIG = firewallConfig as {
  Fields: FirewallField[];
  Operators: FirewallOperator[];
  Actions: FirewallAction[];
  FieldTypes: FirewallFieldType[];
};

const FIELD_TYPES = new Map(CONFIG.FieldTypes.map(field => [field.ui_string, field.field_type]));
const NUMBER_TYPES = new Set(['app_type_id', 'content_category', 'security_category', 'http_response', 'file_size', 'ip_port', 'dns_rtype']);
const PRESENCE_FIELDS = new Set(['access.private_app', 'access.target']);
const QUOTED_LITERAL = /^"(?:[^"\\\r\n]|\\["\\])*"$/;
const NUMBER = /^\d+$/;
const INTEGER_RANGE = /^\d+\.\.\d+$/;

function fieldType(field: FirewallField) {
  return FIELD_TYPES.get(field.ui_string);
}

function arrayField(field: FirewallField) {
  return field.wf_splat ?? field.wf_string + '[*]';
}

function isIpValue(value: string, allowCidr: boolean) {
  const parts = value.split('/');
  const [ip, prefix] = parts;
  if (parts.length > 2 || (prefix !== undefined && (!allowCidr || !NUMBER.test(prefix)))) return false;
  if (ip.includes(':')) {
    if (!/^[a-f\d:.]+$/i.test(ip)) return false;
    try {
      new URL('http://[' + ip + ']/');
      return prefix === undefined || Number(prefix) <= 128;
    } catch { return false; }
  }
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) && ip.split('.').every(octet => Number(octet) <= 255) &&
    (prefix === undefined || Number(prefix) <= 32);
}

function splitVisualSet(input: string) {
  const values: string[] = [];
  let start = 0;
  let quoted = false;
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted && char === '\\') { index++; continue; }
    if (char === '"') quoted = !quoted;
    if (!quoted && char === ',') {
      values.push(input.slice(start, index));
      start = index + 1;
    }
  }
  if (quoted) throw new Error('Close the quoted value.');
  return [...values, input.slice(start)];
}

function quotedValue(literal: string) {
  return QUOTED_LITERAL.test(literal) ? literal.slice(1, -1).replace(/\\(["\\])/g, '$1') : undefined;
}

export interface WirefilterCondition {
  field: string;
  operator: string;
  value: string | string[];
}

export interface WirefilterBlock {
  conditions: WirefilterCondition[];
}

function formatScalar(value: string, selector: FirewallField, operator: FirewallOperator) {
  const type = fieldType(selector);
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('Enter a value.');
  if (!operator.rhs_regex && type === 'ip_address') {
    if (!isIpValue(value, operator.rhs_set)) throw new Error('Enter a valid IPv4 or IPv6 address or CIDR.');
    return value;
  }
  if (!operator.rhs_regex && type && NUMBER_TYPES.has(type)) {
    if (!NUMBER.test(value) && !(type === 'ip_port' && operator.rhs_set && INTEGER_RANGE.test(value))) {
      throw new Error('Enter a whole number.');
    }
    if (type === 'ip_port') {
      const [start, end = start] = value.split('..').map(Number);
      if (start > end || end > 65535) throw new Error('Enter a port or range from 0 through 65535.');
    }
    return value;
  }
  if (type === 'protocol' || type === 'detected_protocol') return JSON.stringify(value.toLowerCase());
  return JSON.stringify(value);
}

function buildCondition(condition: WirefilterCondition, fields: readonly FirewallField[]): string {
  const selector = fields.find(field => field.wf_string === condition.field && !field.deprecated);
  const operator = getOperatorsForField(condition.field, fields).find(operator => operator.ui_string === condition.operator);
  if (!selector || !operator) throw new Error('Select a field and a compatible operator.');
  const field = selector.wf_string;
  const text = typeof condition.value === 'string' ? condition.value.trim() : '';
  if (PRESENCE_FIELDS.has(field)) {
    if (text === 'Present') return field;
    if (text === 'Not Present') return 'not(' + field + ')';
    throw new Error('Choose Present or Not Present.');
  }

  let rhs: string;
  if (operator.rhs_list) {
    const id = text.replace(/^\$/, '');
    if (!/^[\w-]+$/.test(id)) throw new Error('Select a reusable list.');
    rhs = '$' + id;
  } else if (operator.rhs_set) {
    const type = fieldType(selector);
    const items = Array.isArray(condition.value) ? condition.value : type && (NUMBER_TYPES.has(type) || type === 'ip_address')
      ? text.split(/[\s,]+/) : splitVisualSet(text);
    const values = items.map(item => item.trim()).filter(Boolean);
    if (!values.length) throw new Error('Enter at least one value.');
    rhs = '{' + values.map(value => formatScalar(quotedValue(value) ?? value, selector, operator)).join(' ') + '}';
  } else {
    rhs = formatScalar(text, selector, operator);
  }

  const comparison = [selector.splat ? arrayField(selector) : field, operator.wf_string, rhs].join(' ');
  const term = selector.splat ? 'any(' + comparison + ')' : comparison;
  return operator.neg ? 'not(' + term + ')' : term;
}

export function stringifyWirefilter(blocks: WirefilterBlock[], fields: readonly FirewallField[] = CONFIG.Fields): string {
  return blocks.map((block, blockIndex) => {
    if (!block.conditions.length) throw new Error('Add a condition to group ' + (blockIndex + 1) + '.');
    const group = block.conditions.map((condition, index) => {
      try { return buildCondition(condition, fields); } catch (error) {
        const message = error instanceof Error ? error.message : 'Complete this condition.';
        throw new Error('Group ' + (blockIndex + 1) + ', condition ' + (index + 1) + '. ' + message);
      }
    }).join(' and ');
    return block.conditions.length > 1 ? '(' + group + ')' : group;
  }).join(' or ');
}

export function loadWirefilterBlocks(expression: string, fields: readonly FirewallField[]): WirefilterBlock[] | undefined {
  const parsed = parseWirefilter(expression);
  if (!parsed) return [];
  function readCondition(node: WirefilterExpression): WirefilterCondition | undefined {
    const negated = node.kind === 'modifier' && node.operator === 'not';
    const term = negated ? node.clause : node;
    const mapped = term.kind === 'modifier' && term.operator === 'any';
    const match = mapped ? term.clause : term;
    if (match.kind !== 'condition') return;
    const field = fields.find(field => mapped === field.splat && match.field === (mapped ? arrayField(field) : field.wf_string));
    if (!field) return;
    const operator = PRESENCE_FIELDS.has(field.wf_string) ? '==' : negated ? 'not ' + match.operator : match.operator;
    if (!getOperatorsForField(field.wf_string, fields).some(item => item.ui_string === operator)) return;
    return { field: field.wf_string, operator, value: match.values ?? match.value };
  }

  const groups = parsed.kind === 'group' && parsed.operator === 'or' ? parsed.clauses : [parsed];
  const blocks: WirefilterBlock[] = [];
  for (const group of groups) {
    const nodes = group.kind === 'group' && group.operator === 'and' ? group.clauses : [group];
    const conditions: WirefilterCondition[] = [];
    for (const node of nodes) {
      const condition = readCondition(node);
      if (!condition) return;
      conditions.push(condition);
    }
    blocks.push({ conditions });
  }
  // Identical tokens guarantee that typed operands, array scope and grouping survive a visual round trip.
  try { return sameWirefilterTokens(expression, stringifyWirefilter(blocks, fields)) ? blocks : undefined; }
  catch { return undefined; }
}


// Dynamic Helper Functions

export function getSelectors(layer: string, conditionType: 'traffic' | 'identity'): FirewallField[] {
  const layerKey = layer.toLowerCase() === 'network' ? 'l4' : layer.toLowerCase();

  return CONFIG.Fields.filter((f) => !f.deprecated && f.filters.includes(layerKey) && f.condition_type === conditionType);
}

export function getOperatorsForField(fieldWf: string, fields: readonly FirewallField[] = CONFIG.Fields): FirewallOperator[] {
  const field = fields.find((f) => f.wf_string === fieldWf);
  if (!field) return [];

  return CONFIG.Operators.filter((op) => !op.deprecated && field.operators.includes(op.ui_string));
}

export function getActionsForLayer(layer: string): FirewallAction[] {
  const layerKey = layer.toLowerCase() === 'network' ? 'l4' : layer.toLowerCase();

  return CONFIG.Actions.filter((a) => !a.deprecated && (!a.filters || a.filters.includes(layerKey)));
}

export function getActionConfig(action: string): FirewallAction | undefined {
  const normalizedAction = action.toLowerCase();

  return CONFIG.Actions.find((a) => a.wf_string.toLowerCase() === normalizedAction || a.ui_string.toLowerCase() === normalizedAction);
}

export function getListTypeForField(fieldWf: string): 'IP' | 'DOMAIN' | 'EMAIL' | 'URL' | undefined {
  const field = CONFIG.Fields.find((f) => f.wf_string === fieldWf);
  if (!field) return undefined;

  const type = fieldType(field);
  if (type === 'ip_address') return 'IP';
  if (type === 'uri') return 'URL';
  if (type === 'host') return 'DOMAIN';
  if (type === 'email') return 'EMAIL';
  return undefined;
}

// Legacy Map for UI Labels (Dynamically built)
const wf_string_labels = CONFIG.Fields.reduce(
  (acc, f) => {
    acc[f.wf_string] = f.ui_string;
    return acc;
  },
  {} as Record<string, string>
);
const wf_neg_lables = CONFIG.Fields.filter((f) => !!f.wf_string_neg).reduce(
  (acc, f) => {
    if (f.wf_string_neg) acc[f.wf_string_neg] = f.ui_string;
    return acc;
  },
  {} as Record<string, string>
);

export const FIELD_LABELS: Record<string, string> = {
  ...wf_string_labels,
  ...wf_neg_lables
};

export const OPERATORS = CONFIG.Operators.map((op) => {
  let label = op.ui_string;
  if (op.ui_string === '==') label = 'is';
  else if (op.ui_string === '!=') label = 'is not';
  else if (op.ui_string === 'in') label = 'is in';
  else if (op.ui_string === 'not in') label = 'is not in';

  return {
    id: op.ui_string,
    label: label
  };
});
