import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getListTypeForField, getSelectors, loadWirefilterBlocks, stringifyWirefilter } from './wirefilter.util';
import { parseWirefilter, type ParsedCondition, type WirefilterExpression } from './wirefilter-syntax';
import { loadProfileTargeting, profileTargetingSource } from './device-profile-targeting';

function conditions(node: WirefilterExpression | null): ParsedCondition[] {
  if (node?.kind === 'condition') return [node];
  if (node?.kind === 'group') return node.clauses.flatMap(conditions);
  if (node?.kind === 'modifier') return conditions(node.clause);
  return [];
}

test('decodes device-profile email sets without losing their logical grouping', () => {
  const emails = ['first@example.test', 'second@example.test', 'third@example.test'];
  const parsed = parseWirefilter(`identity.email in {${emails.map(email => `"${email}"`).join(' ')}} and os.name == "windows"`);
  assert.equal(parsed?.kind === 'group' && parsed.operator, 'and');
  assert.deepEqual(conditions(parsed), [
    { kind: 'condition', field: 'identity.email', operator: 'in', value: emails.join(', '), values: emails, isList: false },
    { kind: 'condition', field: 'os.name', operator: '==', value: 'windows', isList: false },
  ]);
});

test('edits profile email values visually while retaining the exact source until a change', () => {
  const source = 'identity.email  in  {"first@example.test" "second@example.test"}';
  const draft = loadProfileTargeting(source);
  assert.equal(draft.mode, 'visual');
  assert.equal(profileTargetingSource(draft), source);
  if (draft.mode !== 'visual') return;
  const [condition] = draft.blocks[0].conditions;
  assert.deepEqual(condition.value, ['first@example.test', 'second@example.test']);
  const blocks = [{ conditions: [{ ...condition, value: ['first@example.test', 'third@example.test'] }] }];
  assert.equal(profileTargetingSource({ ...draft, edited: true, blocks }), 'identity.email in {"first@example.test" "third@example.test"}');
  blocks[0].conditions[0].value.push('');
  assert.throws(() => profileTargetingSource({ ...draft, edited: true, blocks }), /empty field/);
});

test('keeps scalar profile group selectors and routes unsupported targeting to advanced Wirefilter', () => {
  const scalar = 'identity.groups.name in {"Engineering" "Support"}';
  const draft = loadProfileTargeting(scalar);
  assert.equal(draft.mode, 'visual');
  if (draft.mode === 'visual') assert.equal(profileTargetingSource({ ...draft, edited: true }), scalar);
  for (const source of ['any(identity.groups[*].name in {"Engineering"})', 'identity.email == "first@example.test" xor os.name == "windows"', 'device.tags["team"] == "admin"']) {
    assert.deepEqual(loadProfileTargeting(source), { mode: 'wirefilter', source });
  }
});

test('serializes typed Gateway values and preserves condition grouping', () => {
  const expression = stringifyWirefilter([
    { conditions: [
      { field: 'net.dst.ip', operator: 'in', value: '192.0.2.0/24, 2001:db8::/32' },
      { field: 'net.dst.port', operator: 'in', value: '443, 8000..8080' },
    ] },
    { conditions: [{ field: 'net.protocol', operator: '==', value: 'TCP' }] },
  ]);
  assert.equal(expression, '(any(net.dst.ip[*] in {192.0.2.0/24 2001:db8::/32}) and net.dst.port in {443 8000..8080}) or net.protocol == "tcp"');
  const parsed = parseWirefilter(expression);
  assert.equal(parsed?.kind === 'group' && parsed.operator, 'or');
  assert.equal(parsed?.kind === 'group' && parsed.clauses[0].kind === 'group' && parsed.clauses[0].operator, 'and');
  assert.deepEqual(conditions(parsed).map(({ field }) => field), ['net.dst.ip[*]', 'net.dst.port', 'net.protocol']);
  assert.equal(stringifyWirefilter([{ conditions: [{ field: 'access.private_app', operator: '==', value: 'Not Present' }] }]), 'not(access.private_app)');
  assert.equal(conditions(parseWirefilter('not(access.private_app)'))[0].value, 'Not Present');
});

test('distinguishes quoted text, literal dollar signs, reusable lists, and text sets', () => {
  const group = { conditions: [
    { field: 'http.request.uri.path', operator: '==', value: '$literal' },
    { field: 'http.request.host', operator: '==', value: '12345' },
    { field: 'identity.email', operator: 'not in list', value: 'team-list' },
    { field: 'identity.groups.name', operator: 'in', value: 'Site Operations, "Ops, Europe"' },
    { field: 'identity.name', operator: '==', value: 'Taylor "Ops" \\ EMEA' },
  ] };
  const expression = stringifyWirefilter([group]);
  assert.match(expression, /http.request.uri.path == "\$literal" and http.request.host == "12345"/);
  assert.match(expression, /not\(identity.email in \$team-list\)/);
  assert.ok(expression.includes('any(identity.groups[*].name in {"Site Operations" "Ops, Europe"})'));
  const parsed = conditions(parseWirefilter(expression));
  assert.equal(parsed?.[0].isList, false);
  assert.equal(parsed?.[0].value, '$literal');
  assert.equal(parsed?.[2].isList, true);
  assert.deepEqual(parsed?.[3].values, ['Site Operations', 'Ops, Europe']);
  assert.equal(parsed?.[4].value, 'Taylor "Ops" \\ EMEA');
  assert.equal(getListTypeForField('identity.email'), 'EMAIL');
  assert.equal(getListTypeForField('net.dst.ip'), 'IP');
});

test('rejects incomplete, incompatible and malformed visual rows', () => {
  assert.throws(() => stringifyWirefilter([{ conditions: [
    { field: 'identity.email', operator: '==', value: 'ops@example.test' },
    { field: 'identity.email', operator: '==', value: ' ' },
  ] }]), /Group 1, condition 2/);
  assert.throws(() => stringifyWirefilter([{ conditions: [{ field: 'net.dst.ip', operator: 'in', value: '192.0.2.0/33' }] }]), /valid IPv4 or IPv6/);
  assert.throws(() => stringifyWirefilter([{ conditions: [{ field: 'net.dst.port', operator: 'in', value: '8080..80' }] }]), /port or range/);
  assert.throws(() => stringifyWirefilter([{ conditions: [{ field: 'identity.email', operator: 'not in list', value: 'team or everyone' }] }]), /reusable list/);
  assert.equal(stringifyWirefilter([]), '');
});

test('loads saved editable visual expressions only when the form preserves their tokens', () => {
  const network = getSelectors('NETWORK', 'traffic');
  const ports = 'any(net.dst.ip[*] in {192.0.2.0/24 2001:db8::/32}) and not(net.dst.port in {443 8000..8080})';
  const loaded = loadWirefilterBlocks(ports, network);
  assert.ok(loaded);
  assert.equal(stringifyWirefilter(loaded), `(${ports})`);
  const identity = getSelectors('HTTP', 'identity');
  assert.deepEqual(loadWirefilterBlocks('any(identity.groups[*].name in {"Site Operations" "Ops, Europe"})', identity), [
    { conditions: [{ field: 'identity.groups.name', operator: 'in', value: ['Site Operations', 'Ops, Europe'] }] },
  ]);
  assert.equal(loadWirefilterBlocks('net.dst.ip == 192.0.2.1', network), undefined);
  assert.equal(loadWirefilterBlocks('net.dst.port == "443"', network), undefined);
  assert.equal(loadWirefilterBlocks('not(net.dst.port == 443)', network), undefined);
  assert.equal(loadWirefilterBlocks('net.dst.port == 443 xor net.dst.port == 80', network), undefined);
});

test('offers the identity selectors on each Gateway layer', () => {
  for (const layer of ['DNS', 'NETWORK', 'HTTP']) {
    assert.ok(getSelectors(layer, 'identity').some(field => field.wf_string === 'identity.oidc_claims'));
  }
});

test('resolves the saved Network rule into two OR groups with scalar IPs and excluded port sets', () => {
  const rule = '(net.dst.ip == 172.21.148.183 and not(net.dst.port in {2283 7580})) or (net.dst.ip == 192.168.1.46 and not(net.dst.port in {8096 3002 445}))';
  const parsed = parseWirefilter(rule);
  assert.ok(parsed?.kind === 'group');
  assert.equal(parsed.operator, 'or');
  assert.deepEqual(parsed.clauses.map(group => group.kind === 'group' && group.operator), ['and', 'and']);
  assert.deepEqual(conditions(parsed).map(({ field, operator, value, values }) => [field, operator, values ?? value]), [
    ['net.dst.ip', '==', '172.21.148.183'], ['net.dst.port', 'not in', ['2283', '7580']],
    ['net.dst.ip', '==', '192.168.1.46'], ['net.dst.port', 'not in', ['8096', '3002', '445']],
  ]);
  assert.equal(conditions(parseWirefilter('net.dst.ip in {10.0.0.0/8}'))[0].field, 'net.dst.ip');
});

test('preserves nested groups, operator precedence, unary negation and aliases', () => {
  const parsed = parseWirefilter('!(net.dst.port eq 443||net.dst.port eq 80)\n&& net.dst.port ge 1024^^net.dst.port le 1025 or net.dst.port ne 53');
  assert.ok(parsed?.kind === 'group' && parsed.operator === 'or');
  const [xor, last] = parsed.clauses;
  assert.ok(xor.kind === 'group' && xor.operator === 'xor');
  assert.ok(xor.clauses[0].kind === 'group' && xor.clauses[0].operator === 'and');
  const negated = xor.clauses[0].clauses[0];
  assert.ok(negated.kind === 'modifier' && negated.operator === 'not');
  assert.ok(negated.clause.kind === 'group' && negated.clause.operator === 'or');
  assert.ok(last.kind === 'condition' && last.operator === '!=');
});

test('keeps explicit negation around equality and array quantifiers', () => {
  const negated = parseWirefilter('not( identity.email == "guest@example.test" )');
  assert.ok(negated?.kind === 'modifier' && negated.operator === 'not');
  assert.ok(negated.clause.kind === 'condition' && negated.clause.operator === '==');

  const array = parseWirefilter('!any(net.dst.ip[*] in {2001:db8::/32})');
  assert.ok(array?.kind === 'modifier' && array.operator === 'not');
  assert.ok(array.clause.kind === 'modifier' && array.clause.operator === 'any');
  assert.equal(conditions(array)[0].operator, 'in');
});

test('resolves mapped comparisons, function operands, literal types and raw strings', () => {
  const parsed = parseWirefilter('any(identity.saml_attributes["department"] in {"Ops, Europe" "On Call"}) and all(identity.groups[*].name != "Guests") and lower(http.request.host) strict wildcard "*.example.test"');
  assert.ok(parsed?.kind === 'group');
  assert.deepEqual(parsed.clauses.map(node => node.kind === 'modifier' ? node.operator : node.kind), ['any', 'all', 'condition']);
  assert.deepEqual(conditions(parsed).map(({ field, operator, value }) => [field, operator, value]), [
    ['identity.saml_attributes["department"]', 'in', 'Ops, Europe, On Call'],
    ['identity.groups[*].name', '!=', 'Guests'],
    ['lower(http.request.host)', 'strict wildcard', '*.example.test'],
  ]);
  const literal = parseWirefilter('http.request.uri.path matches r##"one " or } and [ two"## and net.dst.port in {80 100 .. 200}');
  assert.deepEqual(conditions(literal).map(({ value, values }) => values ?? value), ['one " or } and [ two', ['80', '100 .. 200']]);
  assert.deepEqual(conditions(parseWirefilter('any(http.request.domains[*] in $allowed)'))[0], {
    kind: 'condition', field: 'http.request.domains[*]', operator: 'in list', isList: true, value: 'allowed',
  });
});

test('keeps unrecognized clauses and unbalanced saved expressions verbatim', () => {
  const advanced = 'provider_predicate(" or ) and ")';
  const parsed = parseWirefilter('net.dst.port == 443 and ' + advanced);
  assert.ok(parsed?.kind === 'group');
  assert.deepEqual(parsed.clauses[1], { kind: 'raw', text: advanced });
  for (const expression of ['  (net.dst.port == 443 ', 'identity.email == "ops@example.test" and ']) {
    assert.deepEqual(parseWirefilter(expression), { kind: 'raw', text: expression });
  }
  assert.equal(parseWirefilter(''), null);
});
