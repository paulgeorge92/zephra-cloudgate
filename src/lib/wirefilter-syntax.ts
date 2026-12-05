type Junction = 'and' | 'or' | 'xor';
type Modifier = 'not' | 'any' | 'all';

export interface ParsedCondition {
  kind: 'condition';
  field: string;
  operator: string;
  value: string;
  values?: string[];
  isList: boolean;
}

export type WirefilterExpression = ParsedCondition |
  { kind: 'group'; operator: Junction; clauses: WirefilterExpression[] } |
  { kind: 'modifier'; operator: Modifier; clause: WirefilterExpression } |
  { kind: 'raw'; text: string };

type Token = { text: string; start: number; end: number; closesAt?: number };

// Cloudflare Wirefilter orders binary logic as NOT, AND, XOR, OR.
const junctions = new Map<string, Junction>([['&&', 'and'], ['and', 'and'], ['^^', 'xor'], ['xor', 'xor'], ['||', 'or'], ['or', 'or']]);
const precedence = { or: 0, xor: 1, and: 2 };
const operators = new Map([
  ['eq', '=='], ['==', '=='], ['ne', '!='], ['!=', '!='], ['lt', '<'], ['<', '<'], ['le', '<='], ['<=', '<='],
  ['gt', '>'], ['>', '>'], ['ge', '>='], ['>=', '>='], ['in', 'in'], ['contains', 'contains'], ['~', 'matches'],
  ['matches', 'matches'], ['wildcard', 'wildcard'], ['&', 'bitwise and'], ['bitwise_and', 'bitwise and'],
]);
// Wirefilter can give != different missing-field behavior from NOT around ==.
const negatedLabels = new Map([['in', 'not in'], ['in list', 'not in list'], ['matches', 'does not match']]);
const presence = new Set(['access.private_app', 'access.target']);
const closing = new Map([[')', '('], [']', '['], ['}', '{']]);
const SIMPLE_FIELD = /^[a-z_][\w.]*$/i;
const LIST = /^\$[\w-]+$/;
const REGULAR_STRING = /^"(?:[^"\\]|\\["\\])*"$/u;
const RAW_STRING = /^r(#{0,255})"([\s\S]*)"\1$/;

function valueText(value: string) {
  const raw = RAW_STRING.exec(value);
  if (raw) return raw[2];
  return REGULAR_STRING.test(value) ? value.slice(1, -1).replace(/\\(["\\])/g, '$1') : value;
}

function lex(expression: string) {
  const tokens: Token[] = [];
  const open: number[] = [];
  const token = /\s+|r(#{0,255})"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|&&|\|\||\^\^|==|!=|<=|>=|[()[\]{}!,<>=~&|^]|[^\s"()[\]{}!,<>=~&|^]+/gy;
  let end = 0;
  while (end < expression.length) {
    const match = token.exec(expression);
    if (!match) throw new Error('Unreadable Wirefilter token');
    end = token.lastIndex;
    const [text] = match;
    if (/^\s+$/.test(text)) continue;
    if (text === '(' || text === '[' || text === '{') open.push(tokens.length);
    if (closing.has(text)) {
      const start = open.pop();
      if (start === undefined || tokens[start].text !== closing.get(text)) throw new Error('Unbalanced Wirefilter delimiters');
      tokens[start].closesAt = tokens.length;
    }
    tokens.push({ text, start: match.index, end });
  }
  if (open.length) throw new Error('Unbalanced Wirefilter delimiters');
  return tokens;
}

export function sameWirefilterTokens(left: string, right: string) {
  function tokensWithoutOuterGroup(expression: string) {
    const tokens = lex(expression);
    let start = 0;
    let end = tokens.length;
    while (tokens[start]?.text === '(' && tokens[start].closesAt === end - 1) {
      start++;
      end--;
    }
    return tokens.slice(start, end).map(token => token.text);
  }
  const a = tokensWithoutOuterGroup(left);
  const b = tokensWithoutOuterGroup(right);
  return a.length === b.length && a.every((token, i) => token === b[i]);
}

/** Read saved expressions for display. Cloudflare remains responsible for validating its field schema. */
export function parseWirefilter(expression: string): WirefilterExpression | null {
  if (!expression.trim()) return null;
  try {
    const tokens = lex(expression);
    return parse(tokens, 0, tokens.length, expression, 0);
  } catch {
    return { kind: 'raw', text: expression };
  }
}

function parse(tokens: Token[], start: number, end: number, source: string, depth: number): WirefilterExpression {
  if (start === end || depth > 64) throw new Error('Could not resolve the Wirefilter structure');
  const original = slice(tokens, start, end, source);
  while (tokens[start].text === '(' && tokens[start].closesAt === end - 1) {
    start++;
    end--;
    if (start === end) throw new Error('Empty Wirefilter group');
  }
  const term = slice(tokens, start, end, source);
  let operator: Junction | undefined;
  let splits: number[] = [];
  for (let index = start; index < end; index = (tokens[index].closesAt ?? index) + 1) {
    const next = junctions.get(tokens[index].text);
    if (!next) continue;
    if (!operator || precedence[next] < precedence[operator]) {
      operator = next;
      splits = [];
    }
    if (next === operator) splits.push(index);
  }
  if (operator) {
    let cursor = start;
    const clauses = [...splits, end].map(stop => {
      const clause = parse(tokens, cursor, stop, source, depth + 1);
      cursor = stop + 1;
      return clause;
    });
    return { kind: 'group', operator, clauses };
  }

  const first = tokens[start].text;
  if (first === 'not' || first === '!') {
    const clause = parse(tokens, start + 1, end, source, depth + 1);
    if (clause.kind === 'condition') {
      const operator = negatedLabels.get(clause.operator);
      if (operator) return { ...clause, operator };
      if (clause.operator === 'is present') return { ...clause, operator: 'is not present', value: 'Not Present' };
    }
    return { kind: 'modifier', operator: 'not', clause };
  }
  if ((first === 'any' || first === 'all') && tokens[start + 1]?.closesAt === end - 1 && tokens[start + 1].text === '(') {
    return { kind: 'modifier', operator: first, clause: parse(tokens, start + 2, end - 1, source, depth + 1) };
  }
  if (presence.has(term)) return { kind: 'condition', field: term, operator: 'is present', value: 'Present', isList: false };
  return comparison(tokens, start, end, source) ?? { kind: 'raw', text: original };
}

function comparison(tokens: Token[], start: number, end: number, source: string): ParsedCondition | undefined {
  let found: { index: number; size: number; operator: string } | undefined;
  for (let index = start; index < end; index = (tokens[index].closesAt ?? index) + 1) {
    const text = tokens[index].text;
    const next = tokens[index + 1]?.text;
    const compound = text === 'strict' && next === 'wildcard' ? 'strict wildcard' : text === 'not' && next === 'in' ? 'not in' : undefined;
    const operator = compound ?? operators.get(text);
    if (!operator) continue;
    if (found) return;
    found = { index, size: compound ? 2 : 1, operator };
    if (compound) index++;
  }
  if (!found || found.index === start) return;
  const valueStart = found.index + found.size;
  if (valueStart >= end) throw new Error('Missing Wirefilter operand');
  const first = tokens[start];
  if (!SIMPLE_FIELD.test(first.text) || !validOperand(tokens, start, found.index)) return;
  const field = slice(tokens, start, found.index, source);
  const rhs = slice(tokens, valueStart, end, source);
  const listOperator = found.operator === 'in' || found.operator === 'not in';
  const isList = listOperator && LIST.test(rhs);
  const operator = isList ? `${found.operator} list` : found.operator;
  if (isList) return { kind: 'condition', field, operator, value: rhs.slice(1), isList };
  const set = listOperator && tokens[valueStart].text === '{' && tokens[valueStart].closesAt === end - 1;
  if (listOperator && !set) return;
  const values = set ? setValues(tokens, valueStart + 1, end - 1, source) : undefined;
  if (!set && !validOperand(tokens, valueStart, end)) return;
  return { kind: 'condition', field, operator, value: values?.join(', ') ?? valueText(rhs), ...(values && { values }), isList };
}

function validOperand(tokens: Token[], start: number, end: number) {
  if (end === start + 1) return true;
  // Function calls and indexed fields are kept as exact operands, including mapping and quoted keys.
  let index = start + 1;
  const next = tokens[index];
  if (next?.text === '(' && next.closesAt !== undefined) index = next.closesAt + 1;
  while (index < end) {
    const token = tokens[index];
    if (token.text === '[' && token.closesAt !== undefined) index = token.closesAt + 1;
    else if (/^\.[\w.]+$/.test(token.text)) index++;
    else return false;
  }
  return index === end;
}

function setValues(tokens: Token[], start: number, end: number, source: string) {
  const values: string[] = [];
  for (let index = start; index < end; index++) {
    if (tokens[index].closesAt !== undefined || tokens[index].text === ',') return undefined;
    if (tokens[index + 1]?.text === '..' && index + 2 < end) {
      values.push(slice(tokens, index, index + 3, source));
      index += 2;
    } else {
      values.push(valueText(tokens[index].text));
    }
  }
  return values.length ? values : undefined;
}

function slice(tokens: Token[], start: number, end: number, source: string) {
  return source.slice(tokens[start].start, tokens[end - 1].end);
}
