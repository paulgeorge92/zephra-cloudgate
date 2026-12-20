import Database from 'better-sqlite3';
import { parentPort, workerData, isMainThread } from 'node:worker_threads';
import { isIP } from 'node:net';
import { createHash } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { getDomain } from 'tldts';
import { reportBounds } from './analytics-dirty';
import { normalizeGatewayAction } from '../logs/gateway-log-actions';
import { historicalServiceMatcher, type DestinationEvidence, type MappingEvidence } from './analytics-service-matching';
import { gatewayLogPolicyId } from '../shared/gateway-log-policy-id';
import { tcpCloseOutcome, threatCategoryEvidence } from './analytics-provider-semantics';

type Source = 'dns' | 'network' | 'http' | 'sessions';
type Fact = { dataset: Source; userKey: string; deviceKey: string; emailKey: string; action: string; time: bigint; upload: bigint | null; download: bigint | null; dimensions: { kind: string; key: string }[]; email?: string | null; deviceName?: string | null };
type Sum = { events: bigint; blocked: bigint; upload: bigint; download: bigint; uploadKnown: bigint; downloadKnown: bigint; last: bigint | null };
type Row = { id: string; eventTimeMs: bigint; user_id: string | null; device_id: string | null; email: string | null; decision?: string | null; blocked?: bigint | null; overridden?: bigint | null; action_name?: string | null; query?: string | null; sni?: string | null; http_host?: string | null; destination_ip?: string | null; policy_uuid?: string | null; rule_id?: string | null; query_application_ids?: string | null; application_ids?: string | null; query_category_ids?: string | null; category_ids?: string | null; matchedCategoryIds?: string | null; destination_port?: bigint | null; transport?: string | null; detected_protocol?: string | null; rcode?: bigint | null; http_status_code?: bigint | null; session_id?: string | null; response_time_ms?: bigint | null; is_response_cached?: bigint | null; access_app_aud?: string | null; onramp?: string | null; offramp?: string | null; dst_country?: string | null; loggedDeviceName?: string | null; loggedPolicyName?: string | null };
type Session = { id: string; eventTimeMs: bigint; sessionEndMs: bigint | null; sessionStart: string | null; sessionId: string | null; userId: string | null; deviceId: string | null; email: string | null; deviceName: string | null; bytesSent: bigint | null; bytesReceived: bigint | null; resolvedFqdn: string | null; sni: string | null; originIp: string | null; originPort: bigint | null; offramp: string | null; onrampType: string | null; destinationTunnelId: string | null; destinationReplicaId: string | null; detectedProtocol: string | null; egressRuleId: string | null; connectionCloseReason: string | null; originTlsCertificateValidation: string | null; clientTcpHandshakeMs: bigint | null; clientTlsHandshakeMs: bigint | null; originTlsHandshakeMs: bigint | null; ruleEvaluationMs: bigint | null; durationMs: bigint | null; protocol: string | null };

const fields = ['accountId', 'reportDate', 'dataset', 'userKey', 'deviceKey', 'emailKey', 'action'];
const columns = ['eventCount', 'blockedCount', 'uploadBytes', 'downloadBytes', 'uploadKnown', 'downloadKnown'];
const sourceTables = { dns: 'CloudflareDNSLog', network: 'CloudflareNetworkLog', http: 'CloudflareHTTPLog' } as const;
const identity = (kind: 'user' | 'device', value: string | null, email?: string | null) => {
  const id = value?.trim().toLowerCase();
  if (id) return `cf-${kind}:${id}`;
  if (kind === 'user' && email?.trim()) return `email-unresolved:${createHash('sha256').update(email.trim().toLowerCase()).digest('hex')}`;
  return `unknown:${kind}`;
};
const emailKey = (email: string | null) => (email?.trim() ? `email:${createHash('sha256').update(email.trim().toLowerCase()).digest('hex')}` : 'unknown:email');
const host = (value: string | null) => {
  const raw = value?.trim().replace(/\.$/, '').toLowerCase();
  if (raw === '.') return raw;
  if (!raw || raw.length > 253 || /[^\p{L}\p{N}._:-]/u.test(raw)) return null;
  if (isIP(raw)) return raw;
  const ascii = domainToASCII(raw);
  return ascii || null;
};
const parsedIds = (value: string | null | undefined): string[] | null => {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0) ? [...new Set(parsed as number[])].map(String) : null;
  } catch {
    return null;
  }
};
const ids = (value: string | null | undefined) => parsedIds(value) ?? [];
function newSum(): Sum {
  return { events: 0n, blocked: 0n, upload: 0n, download: 0n, uploadKnown: 0n, downloadKnown: 0n, last: null };
}
function add(map: Map<string, { key: string[]; sum: Sum }>, key: string[], fact: Fact) {
  const serialized = JSON.stringify(key);
  let item = map.get(serialized);
  if (!item) {
    item = { key, sum: newSum() };
    map.set(serialized, item);
  }
  item.sum.events++;
  if (fact.action === 'Block') item.sum.blocked++;
  if (fact.upload !== null) {
    item.sum.upload += fact.upload;
    item.sum.uploadKnown++;
  }
  if (fact.download !== null) {
    item.sum.download += fact.download;
    item.sum.downloadKnown++;
  }
  if (item.sum.last === null || item.sum.last < fact.time) item.sum.last = fact.time;
}

export function buildAnalyticsDate(path: string, accountId: string, date: string, token: string, preview?: { start: bigint; end: bigint; kind: string; dataset: string; action?: string; userKey?: string; deviceKey?: string; emailKey?: string }) {
  const db = new Database(path, { fileMustExist: true });
  db.defaultSafeIntegers(true);
  db.pragma('busy_timeout = 5000');
  try {
    const { start, end } = preview ?? reportBounds(date);
    const partition = preview ? null : (db.prepare('SELECT sourceRevision FROM AnalyticsPartition WHERE accountId = ? AND reportDate = ?').get(accountId, date) as { sourceRevision: bigint } | undefined);
    if (!preview && !partition) return { status: 'missing' };
    const revision = partition?.sourceRevision;
    const core = new Map<string, { key: string[]; sum: Sum }>();
    const hourly = new Map<string, { key: string[]; sum: Sum }>();
    const dimension = new Map<string, { key: string[]; sum: Sum }>();
    // Exact schedule windows are precomputed alongside their local-day partitions.
    // Keep the latest two compatible windows so a newer import can publish incrementally.
    const windows = preview
      ? []
      : (db
          .prepare(
            `SELECT startMs,endMs FROM GatewayLogExplorerWindow
      WHERE accountId=? AND kind<>'replay' AND status='SUCCESS' AND availableFromMs<=startMs
        AND endMs-startMs=86400000 GROUP BY startMs,endMs HAVING COUNT(DISTINCT category)=4
      ORDER BY endMs DESC LIMIT 2`
          )
          .all(accountId) as { startMs: bigint; endMs: bigint }[]);
    const activeWindows = windows.filter((window) => window.startMs < end && window.endMs > start);
    const mappings = db
      .prepare(
        `SELECT applicationId,kind,normalizedKey,validFromMs,verifiedThroughMs,provenance
      FROM AnalyticsApplicationMapping WHERE accountId = ?`
      )
      .all(accountId) as MappingEvidence[];
    const matchService = historicalServiceMatcher(
      mappings,
      db.prepare('SELECT id,publicUrl,destinationUrl FROM Application').all() as {
        id: string;
        publicUrl: string | null;
        destinationUrl: string;
      }[]
    );
    const measurements = new Map<string, { key: string[]; count: bigint; sum: bigint; min: bigint; max: bigint }>();
    const measure = (dataset: Source, name: string, userKey: string, deviceKey: string, mailKey: string, value: bigint | null | undefined) => {
      if (value === null || value === undefined || value < 0n) return;
      const key = [accountId, date, dataset, name, userKey, deviceKey, mailKey];
      const encoded = JSON.stringify(key);
      const item = measurements.get(encoded);
      if (item) {
        item.count++;
        item.sum += value;
        if (item.min > value) item.min = value;
        if (item.max < value) item.max = value;
      } else measurements.set(encoded, { key, count: 1n, sum: value, min: value, max: value });
    };
    const selectedSessions = new Map<string, Session>();
    let excludedSessions = (
      db
        .prepare(
          `SELECT COUNT(*) n FROM CloudflareNetworkSession WHERE sourceAccountId = ?
      AND sessionEndMs IS NULL AND eventTimeMs >= ? AND eventTimeMs < ?`
        )
        .get(accountId, start, end) as { n: bigint }
    ).n;
    const excludedByWindow = new Map(
      activeWindows.map((window) => [
        window.endMs,
        (
          db
            .prepare(
              `SELECT COUNT(*) n FROM CloudflareNetworkSession
      WHERE sourceAccountId=? AND sessionEndMs IS NULL AND eventTimeMs>=? AND eventTimeMs<?`
            )
            .get(accountId, window.startMs > start ? window.startMs : start, window.endMs < end ? window.endMs : end) as { n: bigint }
        ).n
      ])
    );
    const exclude = (row: Session) => {
      excludedSessions++;
      for (const window of activeWindows) if (row.sessionEndMs !== null && row.sessionEndMs >= window.startMs && row.sessionEndMs < window.endMs) excludedByWindow.set(window.endMs, (excludedByWindow.get(window.endMs) ?? 0n) + 1n);
    };
    const appCandidates = new Map<string, Set<string>>();
    const serviceEvidence = new Map<string, DestinationEvidence[]>();
    const siblings = db.prepare('SELECT * FROM CloudflareNetworkSession WHERE sourceAccountId = ? AND sessionId = ? ORDER BY id');
    const comparable = (row: Session) => JSON.stringify([row.sessionStart, row.sessionEndMs, row.bytesSent, row.bytesReceived, row.userId, row.deviceId, row.email, row.originIp, row.originPort, row.resolvedFqdn, row.sni, row.offramp, row.destinationTunnelId], (_key, value) => (typeof value === 'bigint' ? value.toString() : value));
    for (const row of db.prepare(`SELECT * FROM CloudflareNetworkSession WHERE sourceAccountId = ? AND sessionEndMs >= ? AND sessionEndMs < ?`).iterate(accountId, start, end) as Iterable<Session>) {
      if (!row.sessionId?.trim() || !row.sessionEndMs || (row.sessionStart && (!Number.isFinite(Date.parse(row.sessionStart)) || Date.parse(row.sessionStart) > Number(row.sessionEndMs)))) {
        exclude(row);
        continue;
      }
      const versions = siblings.all(accountId, row.sessionId) as Session[];
      if (versions.some((version) => comparable(version) !== comparable(row))) {
        exclude(row);
        continue;
      }
      if (versions[0].id === row.id) selectedSessions.set(row.id, row);
    }
    for (const table of ['CloudflareNetworkLog', 'CloudflareHTTPLog']) {
      const sql = `SELECT s.id AS factId, e.application_ids AS apps, e.user_id AS userId,
        e.device_id AS deviceId, e.email AS email, e.eventTimeMs AS eventTimeMs, e.destination_ip AS address,
        ${table === 'CloudflareHTTPLog' ? 'e.http_host AS host, e.access_app_aud AS audience, e.destination_port AS port' : 'e.sni AS host, NULL AS audience, e.destination_port AS port'} FROM CloudflareNetworkSession s JOIN ${table} e
        ON e.sourceAccountId = s.sourceAccountId AND e.session_id = s.sessionId AND e.logSource = 'log_explorer'
        WHERE s.sourceAccountId = ? AND s.sessionEndMs >= ? AND s.sessionEndMs < ? AND s.sessionId IS NOT NULL`;
      for (const row of db.prepare(sql).iterate(accountId, start, end) as Iterable<{
        factId: string;
        apps: string | null;
        userId: string | null;
        deviceId: string | null;
        email: string | null;
        eventTimeMs: bigint;
        host: string | null;
        address: string | null;
        audience: string | null;
        port: bigint | null;
      }>) {
        const session = selectedSessions.get(row.factId);
        if (!session) continue;
        const began = session.sessionStart ? Date.parse(session.sessionStart) : NaN;
        if ((row.userId && session.userId && row.userId.trim().toLowerCase() !== session.userId.trim().toLowerCase()) || (row.deviceId && session.deviceId && row.deviceId.trim().toLowerCase() !== session.deviceId.trim().toLowerCase()) || (row.email && session.email && row.email.trim().toLowerCase() !== session.email.trim().toLowerCase()) || (session.sessionEndMs !== null && row.eventTimeMs > session.sessionEndMs) || (Number.isFinite(began) && row.eventTimeMs < BigInt(began))) {
          continue;
        }
        const found = appCandidates.get(row.factId) ?? new Set<string>();
        for (const id of ids(row.apps)) found.add(id);
        appCandidates.set(row.factId, found);
        const evidence = serviceEvidence.get(row.factId) ?? [];
        evidence.push({ names: [row.host], address: row.address, port: row.port, audience: row.audience, at: row.eventTimeMs, ...(Number.isFinite(began) ? { sessionStart: BigInt(began) } : {}) });
        serviceEvidence.set(row.factId, evidence);
      }
    }
    const accept = (fact: Fact) => {
      const common = [accountId, date, fact.dataset, fact.userKey, fact.deviceKey, fact.emailKey, fact.action];
      add(core, common, fact);
      const offset = 330n * 60_000n;
      add(hourly, [accountId, date, String(((fact.time + offset) / 3_600_000n) * 3_600_000n - offset), fact.dataset, fact.userKey, fact.deviceKey, fact.emailKey, fact.action], fact);
      if (fact.email?.trim()) fact.dimensions.push({ kind: 'emailLabel', key: fact.email.trim() });
      if (fact.deviceName?.trim()) fact.dimensions.push({ kind: 'deviceLabel', key: fact.deviceName.trim() });
      const slots = activeWindows.filter((window) => fact.time >= window.startMs && fact.time < window.endMs);
      for (const window of slots) {
        const prefix = `window:${window.endMs}:`;
        add(dimension, [accountId, date, fact.dataset, prefix + 'core', 'all', fact.userKey, fact.deviceKey, fact.emailKey, fact.action], fact);
        const bucket = window.startMs + ((fact.time - window.startMs) / 3_600_000n) * 3_600_000n;
        add(dimension, [accountId, date, fact.dataset, prefix + 'hour', String(bucket), fact.userKey, fact.deviceKey, fact.emailKey, fact.action], fact);
      }
      const unique = new Set<string>();
      for (const item of fact.dimensions) {
        if (!item.key || unique.has(item.kind + ':' + item.key)) continue;
        unique.add(item.kind + ':' + item.key);
        add(dimension, [accountId, date, fact.dataset, item.kind, item.key, fact.userKey, fact.deviceKey, fact.emailKey, fact.action], fact);
        for (const window of slots) add(dimension, [accountId, date, fact.dataset, `window:${window.endMs}:${item.kind}`, item.key, fact.userKey, fact.deviceKey, fact.emailKey, fact.action], fact);
      }
    };
    for (const dataset of ['dns', 'network', 'http'] as const) {
      const table = sourceTables[dataset];
      for (const row of db.prepare(`SELECT * FROM ${table} WHERE sourceAccountId = ? AND eventTimeMs >= ? AND eventTimeMs < ?`).iterate(accountId, start, end) as Iterable<Row>) {
        const dimensions: Fact['dimensions'] = [];
        const target = host(dataset === 'dns' ? (row.query ?? null) : dataset === 'http' ? (row.http_host ?? null) : (row.sni ?? row.destination_ip ?? null));
        const domain = target && target !== '.' && !isIP(target) ? (getDomain(target) ?? target) : null;
        if (target) {
          dimensions.push({ kind: 'host', key: target });
          if (domain) dimensions.push({ kind: 'domain', key: domain });
        }
        const policy = dataset === 'dns' ? row.policy_uuid : row.rule_id;
        if (policy?.trim()) {
          const key = gatewayLogPolicyId(policy);
          dimensions.push({ kind: 'policy', key });
          if (row.loggedPolicyName?.trim()) dimensions.push({ kind: 'policyLabel', key: JSON.stringify([key, row.loggedPolicyName.trim()]) });
        }
        const applicationIds = ids(dataset === 'dns' ? row.query_application_ids : row.application_ids);
        for (const id of applicationIds) {
          dimensions.push({ kind: 'application', key: id });
          if (target) dimensions.push({ kind: 'applicationHost', key: JSON.stringify([id, target]) });
          if (domain && dataset === 'dns') dimensions.push({ kind: 'applicationDomain', key: JSON.stringify([id, domain]) });
        }
        const rawCategories = dataset === 'dns' ? row.query_category_ids : row.category_ids;
        const parsedCategories = parsedIds(rawCategories);
        const categoryIds = parsedCategories ?? [];
        for (const id of categoryIds) {
          dimensions.push({ kind: 'category', key: id });
          if (policy) dimensions.push({ kind: 'policyCategory', key: JSON.stringify([gatewayLogPolicyId(policy), id]) });
          if (target) dimensions.push({ kind: 'hostCategory', key: JSON.stringify([target, id]) });
          if (domain && dataset === 'dns') dimensions.push({ kind: 'domainCategory', key: JSON.stringify([domain, id]) });
          for (const appId of applicationIds) dimensions.push({ kind: 'applicationCategory', key: JSON.stringify([appId, id]) });
        }
        const action = normalizeGatewayAction(dataset, dataset === 'dns' ? row.decision : row.action_name, dataset === 'dns' && row.blocked === 1n, dataset === 'dns' && row.overridden === 1n);
        if (action === 'Block') {
          const evidence = threatCategoryEvidence(categoryIds, parsedCategories !== null);
          dimensions.push({ kind: 'threatEvidence', key: evidence });
          if (policy) dimensions.push({ kind: 'policyThreatEvidence', key: JSON.stringify([gatewayLogPolicyId(policy), evidence]) });
        }
        if (dataset === 'dns') {
          for (const id of ids(row.matchedCategoryIds)) dimensions.push({ kind: 'matchedCategory', key: id });
          if (row.rcode !== null && row.rcode !== undefined) dimensions.push({ kind: 'rcode', key: String(row.rcode) });
        }
        if (dataset === 'http' && row.http_status_code !== null && row.http_status_code !== undefined) dimensions.push({ kind: 'httpStatus', key: String(row.http_status_code) });
        if (dataset === 'network') {
          if (row.destination_port !== null && row.destination_port !== undefined) dimensions.push({ kind: 'port', key: String(row.destination_port) });
          if (row.transport) dimensions.push({ kind: 'transport', key: row.transport });
          if (row.detected_protocol) dimensions.push({ kind: 'protocol', key: row.detected_protocol });
        }
        const userKey = identity('user', row.user_id, row.email);
        const deviceKey = identity('device', row.device_id);
        const mailKey = emailKey(row.email);
        if (dataset === 'dns') {
          measure(dataset, 'responseTimeMs', userKey, deviceKey, mailKey, row.response_time_ms);
          const cacheFlag = row.is_response_cached === 0n || row.is_response_cached === 1n ? row.is_response_cached : null;
          measure(dataset, 'cacheHit', userKey, deviceKey, mailKey, cacheFlag);
          for (const window of activeWindows.filter((w) => row.eventTimeMs >= w.startMs && row.eventTimeMs < w.endMs)) {
            measure(dataset, `window:${window.endMs}:responseTimeMs`, userKey, deviceKey, mailKey, row.response_time_ms);
            measure(dataset, `window:${window.endMs}:cacheHit`, userKey, deviceKey, mailKey, cacheFlag);
          }
        }
        if (row.offramp) dimensions.push({ kind: 'route', key: row.offramp.trim().toLowerCase() });
        if (row.dst_country) dimensions.push({ kind: 'country', key: row.dst_country.trim().toUpperCase() });
        if (dataset === 'http' && row.access_app_aud) dimensions.push({ kind: 'privateAppAudience', key: row.access_app_aud });
        const decision = matchService([{ names: [target], address: dataset === 'dns' ? null : row.destination_ip, port: row.destination_port, audience: row.access_app_aud, route: dataset === 'dns' ? null : row.offramp, at: row.eventTimeMs }]);
        dimensions.push({ kind: 'service', key: decision.key });
        if (decision.candidateApplicationId) dimensions.push({ kind: 'unverifiedCandidate', key: decision.candidateApplicationId });
        if (decision.key.startsWith('app:') && target) dimensions.push({ kind: 'serviceHost', key: JSON.stringify([decision.key, target]) });
        if (decision.key.startsWith('app:') && policy) dimensions.push({ kind: 'servicePolicy', key: JSON.stringify([decision.key, gatewayLogPolicyId(policy)]) });
        if (policy && target) dimensions.push({ kind: 'policyHost', key: JSON.stringify([gatewayLogPolicyId(policy), target]) });
        if (decision.key === 'other:internet') {
          for (const item of dimensions.filter((item) => ['host', 'domain', 'application', 'category'].includes(item.kind))) {
            dimensions.push({ kind: `internet:${item.kind}`, key: item.key });
          }
        }
        accept({ dataset, userKey, deviceKey, emailKey: mailKey, action, time: row.eventTimeMs, upload: null, download: null, dimensions, email: row.email, deviceName: row.loggedDeviceName });
      }
    }
    for (const row of selectedSessions.values()) {
      const name = host(row.resolvedFqdn ?? row.sni ?? row.originIp);
      const apps = [...(appCandidates.get(row.id) ?? [])];
      const app = apps.length > 1 ? 'ambiguous' : apps.length === 1 ? apps[0] : 'unclassified';
      const route = row.offramp?.trim().toUpperCase() || 'unknown';
      const began = row.sessionStart ? Date.parse(row.sessionStart) : NaN;
      const decision = matchService([{ names: [row.resolvedFqdn, row.sni], address: row.originIp, port: row.originPort, route, at: row.sessionEndMs!, ...(Number.isFinite(began) ? { sessionStart: BigInt(began) } : {}) }, ...(serviceEvidence.get(row.id) ?? [])]);
      const dimensions: Fact['dimensions'] = [
        { kind: 'attributedApplication', key: app },
        { kind: 'route', key: route },
        { kind: 'service', key: decision.key },
        { kind: 'serviceEvidence', key: decision.evidence },
        { kind: 'serviceRoute', key: JSON.stringify([decision.key, route]) }
      ];
      const closeOutcome = tcpCloseOutcome(row.protocol, row.connectionCloseReason);
      dimensions.push({ kind: 'tcpCloseOutcome', key: closeOutcome });
      if (decision.key.startsWith('app:')) dimensions.push({ kind: 'serviceTcpOutcome', key: JSON.stringify([decision.key, closeOutcome]) });
      if (decision.candidateApplicationId) dimensions.push({ kind: 'unverifiedCandidate', key: decision.candidateApplicationId });
      if (decision.key === 'other:internet') dimensions.push({ kind: 'internetApplication', key: app });
      if (name) dimensions.push({ kind: 'destination', key: name }, { kind: 'host', key: name });
      if (name && decision.key.startsWith('app:')) dimensions.push({ kind: 'serviceHost', key: JSON.stringify([decision.key, name]) });
      if (name && decision.key === 'other:internet') dimensions.push({ kind: 'internetApplicationHost', key: JSON.stringify([app, name]) });
      if (row.connectionCloseReason && decision.key.startsWith('app:')) dimensions.push({ kind: 'serviceCloseReason', key: JSON.stringify([decision.key, row.connectionCloseReason]) });
      if (row.destinationTunnelId) dimensions.push({ kind: 'tunnel', key: row.destinationTunnelId });
      if (row.destinationReplicaId) dimensions.push({ kind: 'replica', key: row.destinationReplicaId });
      if (row.egressRuleId) dimensions.push({ kind: 'egressRule', key: row.egressRuleId });
      if (row.connectionCloseReason) dimensions.push({ kind: 'closeReason', key: row.connectionCloseReason });
      if (row.originTlsCertificateValidation) dimensions.push({ kind: 'tlsCertificateResult', key: row.originTlsCertificateValidation });
      if (row.onrampType) dimensions.push({ kind: 'onramp', key: row.onrampType });
      if (row.detectedProtocol) dimensions.push({ kind: 'protocol', key: row.detectedProtocol });
      const userKey = identity('user', row.userId, row.email);
      const deviceKey = identity('device', row.deviceId);
      const mailKey = emailKey(row.email);
      for (const [name, value] of [
        ['durationMs', row.durationMs],
        ['clientTcpHandshakeMs', row.clientTcpHandshakeMs],
        ['clientTlsHandshakeMs', row.clientTlsHandshakeMs],
        ['originTlsHandshakeMs', row.originTlsHandshakeMs],
        ['ruleEvaluationMs', row.ruleEvaluationMs]
      ] as const) {
        measure('sessions', name, userKey, deviceKey, mailKey, value);
        for (const window of activeWindows.filter((w) => row.sessionEndMs! >= w.startMs && row.sessionEndMs! < w.endMs)) measure('sessions', `window:${window.endMs}:${name}`, userKey, deviceKey, mailKey, value);
      }
      accept({ dataset: 'sessions', userKey, deviceKey, emailKey: mailKey, action: 'Completed', time: row.sessionEndMs!, upload: row.bytesSent !== null && row.bytesSent >= 0n ? row.bytesSent : null, download: row.bytesReceived !== null && row.bytesReceived >= 0n ? row.bytesReceived : null, dimensions, email: row.email, deviceName: row.deviceName });
    }
    const expected = Object.fromEntries(['dns', 'network', 'http'].map((dataset) => [dataset, db.prepare(`SELECT count(*) n FROM ${sourceTables[dataset as keyof typeof sourceTables]} WHERE sourceAccountId = ? AND eventTimeMs >= ? AND eventTimeMs < ?`).get(accountId, start, end) as { n: bigint }]));
    for (const dataset of ['dns', 'network', 'http']) {
      const actual = [...core.values()].filter((item) => item.key[2] === dataset).reduce((n, item) => n + item.sum.events, 0n);
      if (actual !== (expected[dataset] as { n: bigint }).n) throw new Error('Analytics event count validation failed.');
    }
    const totalSessions = [...core.values()].filter((item) => item.key[2] === 'sessions').reduce((n, item) => n + item.sum.events, 0n);
    if (totalSessions !== BigInt(selectedSessions.size)) throw new Error('Analytics session count validation failed.');
    for (const field of ['events', 'upload', 'download', 'uploadKnown', 'downloadKnown'] as const) {
      const measured = [...core.values()].filter((item) => item.key[2] === 'sessions').reduce((n, item) => n + item.sum[field], 0n);
      const attributed = [...dimension.values()].filter((item) => item.key[2] === 'sessions' && item.key[3] === 'service').reduce((n, item) => n + item.sum[field], 0n);
      if (measured !== attributed) throw new Error('Exclusive service reconciliation failed.');
    }
    if (preview) {
      const matches = (key: string[], user: number, device: number, email: number) => (!preview.userKey || key[user] === preview.userKey) && (!preview.deviceKey || key[device] === preview.deviceKey) && (!preview.emailKey || key[email] === preview.emailKey);
      return { status: 'preview', excludedSessions, core: [...core.values()].filter((row) => matches(row.key, 3, 4, 5)), hourly: [...hourly.values()].filter((row) => matches(row.key, 4, 5, 6)), dimension: [...dimension.values()].filter((row) => row.key[2] === preview.dataset && row.key[3] === preview.kind && (!preview.action || row.key[8] === preview.action) && matches(row.key, 5, 6, 7)), measurements: [...measurements.values()].filter((row) => matches(row.key, 4, 5, 6)) };
    }
    for (const window of activeWindows) {
      const key = [accountId, date, 'sessions', `window:${window.endMs}:marker`, 'all', 'unknown:user', 'unknown:device', 'unknown:email', 'Completed'];
      dimension.set(JSON.stringify(key), { key, sum: { ...newSum(), events: excludedByWindow.get(window.endMs) ?? 0n } });
    }
    const insert = (table: string, rows: Map<string, { key: string[]; sum: Sum }>, hasLast: boolean) => {
      const keys = table === 'AnalyticsDailyDimension' ? [...fields.slice(0, 3), 'kind', 'dimensionKey', ...fields.slice(3)] : table === 'AnalyticsHourlyCore' ? ['accountId', 'reportDate', 'hourStartMs', ...fields.slice(2)] : fields;
      const names = [...keys, ...columns, ...(hasLast ? ['lastObservedMs'] : [])];
      const statement = db.prepare(`INSERT INTO ${table} (${names.map((x) => '"' + x + '"').join(',')}) VALUES (${names.map(() => '?').join(',')})`);
      for (const { key, sum } of rows.values()) statement.run(...key.map((value, index) => (table === 'AnalyticsHourlyCore' && index === 2 ? BigInt(value) : value)), sum.events, sum.blocked, sum.upload, sum.download, sum.uploadKnown, sum.downloadKnown, ...(hasLast ? [sum.last] : []));
    };
    const publish = db.transaction(() => {
      const state = db.prepare('SELECT leaseToken, leaseUntilMs FROM AnalyticsState WHERE accountId = ?').get(accountId) as { leaseToken: string; leaseUntilMs: bigint } | undefined;
      const current = db.prepare('SELECT sourceRevision FROM AnalyticsPartition WHERE accountId = ? AND reportDate = ?').get(accountId, date) as { sourceRevision: bigint } | undefined;
      if (state?.leaseToken !== token || !state.leaseUntilMs || state.leaseUntilMs <= BigInt(Date.now()) || current?.sourceRevision !== revision) return false;
      for (const table of ['AnalyticsDailyCore', 'AnalyticsDailyDimension', 'AnalyticsDailyMeasurement']) db.prepare(`DELETE FROM ${table} WHERE accountId = ? AND reportDate = ?`).run(accountId, date);
      db.prepare('DELETE FROM AnalyticsHourlyCore WHERE accountId = ? AND reportDate = ?').run(accountId, date);
      insert('AnalyticsDailyCore', core, true);
      insert('AnalyticsHourlyCore', hourly, false);
      insert('AnalyticsDailyDimension', dimension, true);
      const insertMeasurement = db.prepare(`INSERT INTO AnalyticsDailyMeasurement
        (accountId,reportDate,dataset,measure,userKey,deviceKey,emailKey,sampleCount,sampleSum,sampleMin,sampleMax)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
      for (const { key, count, sum, min, max } of measurements.values()) insertMeasurement.run(...key, count, sum, min, max);
      db.prepare(
        `UPDATE AnalyticsPartition SET publishedRevision = ?, definitionVersion = 2,
        excludedSessionRows = ?, status = 'published', publishedAt = CURRENT_TIMESTAMP, lastError = NULL
        WHERE accountId = ? AND reportDate = ?`
      ).run(revision, excludedSessions, accountId, date);
      return true;
    });
    return { status: publish.immediate() ? 'published' : 'stale', coreRows: core.size, dimensionRows: dimension.size };
  } finally {
    db.close();
  }
}

if (!isMainThread && parentPort) {
  const { databasePath, accountId, date, token, preview } = workerData as { databasePath: string; accountId: string; date: string; token: string; preview?: { start: bigint; end: bigint; kind: string; dataset: string; action?: string; userKey?: string; deviceKey?: string; emailKey?: string } };
  try {
    parentPort.postMessage(buildAnalyticsDate(databasePath, accountId, date, token, preview));
  } catch (error) {
    parentPort.postMessage({ status: 'failed', error: error instanceof Error ? error.message : 'Analytics build failed.' });
  }
}
