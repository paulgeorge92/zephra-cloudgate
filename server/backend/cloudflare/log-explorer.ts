import axios from 'axios';
import { setTimeout as sleep } from 'node:timers/promises';
import type { GatewayImportCategory } from '../shared/types';

export const explorerDatasets = {
  dns: {
    name: 'gateway_dns',
    required: 'QueryID QueryName ResolverDecision',
    fields: 'Datetime QueryID UserID Email DeviceID DeviceName QueryName QueryApplicationIDs QueryCategoryIDs MatchedCategoryIDs PolicyID PolicyName ResolverDecision QueryType RCode ResponseTimeMs IsResponseCached ResolvedIPs QueryTypeName Protocol SrcIPCountryCode',
  },
  network: {
    name: 'gateway_network',
    required: 'SessionID Action',
    fields: 'Datetime SessionID UserID Email DeviceID DeviceName DestinationIP DestinationPort DestinationIPCountryCode SNI ApplicationIDs CategoryIDs TransportProtocol DetectedProtocol Action PolicyID PolicyName Onramp Offramp SourceIPCountryCode SourcePort VirtualNetworkID',
  },
  http: {
    name: 'gateway_http',
    required: 'RequestID Action',
    fields: 'Datetime RequestID SessionID UserID Email DeviceID DeviceName HTTPHost URL HTTPMethod HTTPStatusCode UserAgent ApplicationIDs CategoryIDs Action PolicyID PolicyName DestinationIP DestinationPort DestinationIPCountryCode PrivateAppAUD Offramp SourceIPCountryCode HTTPVersion',
  },
  sessions: {
    name: 'zero_trust_network_sessions',
    required: 'SessionID SessionStartTime SessionEndTime BytesSent BytesReceived',
    fields: 'SessionID SessionStartTime SessionEndTime UserID Email DeviceID DeviceName BytesSent BytesReceived OriginIP OriginPort ResolvedFQDN SNI Protocol DetectedProtocol OnrampType Offramp DestinationTunnelID DestinationReplicaID EgressRuleID EgressRuleName ConnectionCloseReason ClientTCPHandshakeDurationMs ClientTLSHandshakeDurationMs OriginTLSHandshakeDurationMs OriginTLSCertificateValidationResult RuleEvaluationDurationMs',
  },
} as const satisfies Record<GatewayImportCategory, { name: string; required: string; fields: string }>;

export type ExplorerRow = Record<string, unknown>;
export type ExplorerDataset = {
  category: GatewayImportCategory;
  name: string;
  timestamp: string;
  fields: string[];
  unavailable: string[];
  createdAtMs: number;
};
export type ExplorerInterval = { from: bigint; to: bigint };
export const nanosecondsPerMs = 1_000_000n;
export const nsPerSecond = 1_000_000_000n;
const identifier = /^[a-z][a-z0-9_]*$/i;
const requestTimeoutMs = 35_000;

export class ExplorerError extends Error {
  constructor(message: string, readonly kind: 'transient' | 'narrow' | 'configuration' | 'incomplete',
    readonly status?: number, readonly retryAfterMs?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ExplorerError';
  }
}

export function explorerTimestamp(value: unknown): bigint | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/i.exec(value);
  if (!match) return null;
  const whole = Date.parse(match[1] + match[3]);
  if (!Number.isFinite(whole)) return null;
  return BigInt(whole) * nanosecondsPerMs + BigInt((match[2] ?? '').padEnd(9, '0'));
}

export function explorerIso(ns: bigint) {
  const fractional = (ns % nsPerSecond + nsPerSecond) % nsPerSecond;
  const second = (ns - fractional) / nanosecondsPerMs;
  const date = new Date(Number(second)).toISOString();
  return fractional ? date.replace('.000Z', '.' + fractional.toString().padStart(9, '0').replace(/0+$/, '') + 'Z') : date.replace('.000Z', 'Z');
}

export function parseExplorerJson(text: string) {
  // Recover integer lexemes before JSON's Number conversion loses precision.
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || Number.isSafeInteger(value)) return value;
    if (!context?.source || !/^-?\d+$/.test(context.source)) throw new Error('An Explorer integer could not be decoded losslessly.');
    return BigInt(context.source);
  }) as unknown;
}

function record(value: unknown): ExplorerRow | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ExplorerRow : null;
}

function lowerKeys(value: unknown): ExplorerRow {
  const fields = record(value);
  if (!fields) throw new ExplorerError('Cloudflare returned an invalid log row.', 'incomplete');
  const normalized: ExplorerRow = Object.create(null);
  for (const [key, item] of Object.entries(fields)) {
    const lower = key.toLowerCase();
    if (Object.hasOwn(normalized, lower)) throw new ExplorerError('Cloudflare returned duplicate log fields.', 'incomplete');
    normalized[lower] = item;
  }
  return normalized;
}

function retryAfterMs(raw: unknown) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
  const text = String(raw).trim();
  const delay = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, delay) : undefined;
}

export class LogExplorerClient {
  private readonly base: string;
  private discovery?: Promise<[ExplorerRow[], ExplorerRow[]]>;
  private retryNotBefore = 0;
  readonly metrics = { requests: 0, retries: 0, queryMs: 0 };

  constructor(readonly accountId: string, private readonly auth: Record<string, string>, private readonly signal?: AbortSignal) {
    if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new ExplorerError('The configured Cloudflare account ID is invalid.', 'configuration');
    this.base = 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/logs/explorer/';
  }

  private async request(path: string, sql?: string, expectedDataset?: string): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      if (this.signal?.aborted) throw new ExplorerError('The Log Explorer import was interrupted.', 'transient');
      const cooldown = this.retryNotBefore - Date.now();
      if (cooldown > 45_000) throw new ExplorerError('Cloudflare rate-limited the log import.', 'transient', 429, cooldown);
      if (cooldown > 0) await sleep(cooldown, undefined, { signal: this.signal });
      const started = performance.now();
      this.metrics.requests += 1;
      if (attempt) this.metrics.retries += 1;
      let problem: ExplorerError;
      try {
        const response = await axios({
          method: sql === undefined ? 'GET' : 'POST', url: this.base + path,
          headers: { ...this.auth, Accept: 'application/json', ...(sql !== undefined ? { 'Content-Type': 'text/plain' } : {}) },
          data: sql, responseType: 'text', transformResponse: value => value, maxRedirects: 0,
          timeout: requestTimeoutMs, maxContentLength: 24 * 1024 * 1024, validateStatus: () => true, signal: this.signal,
        });
        const status = response.status;
        if (status === 429) {
          const retryAfter = retryAfterMs(response.headers?.['retry-after']);
          if (retryAfter !== undefined) this.retryNotBefore = Math.max(this.retryNotBefore, Date.now() + retryAfter);
          throw new ExplorerError('Cloudflare rate-limited the log import.', 'transient', status, retryAfter);
        }
        if (status === 422 || status === 507 || status === 504) throw new ExplorerError('Cloudflare needs a smaller log query.', 'narrow', status);
        if (status >= 500) throw new ExplorerError('Cloudflare could not serve the log request.', 'transient', status);
        const envelope = record(typeof response.data === 'string' ? parseExplorerJson(response.data) : response.data);
        const codes = (Array.isArray(envelope?.errors) ? envelope.errors : [])
          .map(error => record(error)?.code).filter(code => typeof code === 'number' && Number.isSafeInteger(code));
        if (status >= 400 || envelope?.success === false) {
          throw new ExplorerError('Cloudflare rejected the Log Explorer request (HTTP ' + status +
            (codes.length ? ', codes ' + codes.join(', ') : '') + ').', 'configuration', status);
        }
        if (envelope?.success !== true || !Object.hasOwn(envelope, 'result') || codes.length) {
          throw new ExplorerError('Cloudflare returned an incomplete Log Explorer response.', 'incomplete', status);
        }
        const dataset = record(envelope.result_info)?.dataset;
        if (expectedDataset && dataset !== undefined && dataset !== expectedDataset) {
          throw new ExplorerError('Cloudflare returned a different log dataset.', 'incomplete', status);
        }
        return envelope.result;
      } catch (error) {
        if (this.signal?.aborted) throw new ExplorerError('The Log Explorer import was interrupted.', 'transient');
        problem = error instanceof ExplorerError ? error :
          axios.isAxiosError(error) ? new ExplorerError(
            error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT'
              ? 'The Log Explorer request timed out.' : 'CloudGate could not receive the Log Explorer response.',
            sql !== undefined && ['ECONNABORTED', 'ETIMEDOUT', 'ERR_BAD_RESPONSE'].includes(error.code ?? '') ? 'narrow' : 'transient',
          ) : new ExplorerError('Cloudflare returned an invalid Log Explorer response.', 'incomplete');
      } finally {
        if (sql !== undefined) this.metrics.queryMs += Math.round(performance.now() - started);
      }
      if (problem.kind !== 'transient' || attempt >= 2) throw problem;
      const delay = problem.retryAfterMs ?? 350 * 2 ** attempt + Math.floor(Math.random() * 250);
      if (delay > 45_000) throw problem;
      await sleep(delay, undefined, { signal: this.signal });
    }
  }

  async dataset(category: GatewayImportCategory): Promise<ExplorerDataset> {
    this.discovery ??= Promise.all([this.list('datasets/available'), this.list('datasets')]);
    const [available, configured] = await this.discovery;
    const spec = explorerDatasets[category];
    const definition = available.find(item => item.dataset === spec.name && item.object_type === 'account');
    const instances = configured.filter(item => item.dataset === spec.name && item.object_type === 'account');
    const instance = instances[0];
    if (!definition || instances.length !== 1 || typeof instance.dataset_id !== 'string' ||
        !/^[a-f0-9]{32}$/i.test(instance.dataset_id)) {
      throw new ExplorerError(spec.name + ' needs one configured account-level Log Explorer dataset.', 'configuration');
    }
    const details = record(await this.request('datasets/' + instance.dataset_id));
    if (details?.enabled !== true || details.dataset !== spec.name || details.object_type !== 'account' ||
        details.object_id !== this.accountId || details.dataset_id !== instance.dataset_id) {
      throw new ExplorerError(spec.name + ' is disabled or its configured dataset could not be verified.', 'configuration');
    }
    if (typeof details.filter === 'string' && details.filter.trim()) {
      throw new ExplorerError(spec.name + ' filters events at Cloudflare. Configure All events before importing complete coverage.', 'configuration');
    }
    const timestamp = typeof definition.timestamp_field === 'string' ? definition.timestamp_field.toLowerCase() : '';
    const properties = record(record(definition.schema)?.properties);
    const createdAt = explorerTimestamp(details.created_at);
    if (!identifier.test(timestamp) || !properties || createdAt === null || !Array.isArray(details.fields)) {
      throw new ExplorerError(spec.name + ' has an incomplete schema or dataset configuration.', 'configuration');
    }
    const schemaNames = new Map(Object.keys(properties).map(key => [key.toLowerCase(), key]));
    const enabled = new Set(details.fields.flatMap(value => {
      const field = record(value);
      return field?.enabled === true && typeof field.name === 'string' ? [field.name.toLowerCase()] : [];
    }));
    const selected = Array.from(new Set([timestamp, ...spec.fields.toLowerCase().split(' ')]));
    const required = [timestamp, ...spec.required.toLowerCase().split(' ')];
    const unavailable = selected.filter(field => !schemaNames.has(field) || !enabled.has(field));
    const missing = required.filter(field => unavailable.includes(field));
    if (missing.length) throw new ExplorerError(spec.name + ' is missing enabled fields: ' + missing.join(', ') + '.', 'configuration');

    return { category, name: spec.name, timestamp, fields: selected.filter(field => !unavailable.includes(field)),
      unavailable, createdAtMs: Number(createdAt / nanosecondsPerMs) };
  }

  private async list(path: string) {
    const list = await this.request(path);
    if (!Array.isArray(list)) throw new ExplorerError('Cloudflare returned an invalid dataset list.', 'incomplete');
    return list.map(lowerKeys);
  }

  private async query(dataset: ExplorerDataset, projection: string, interval: ExplorerInterval, limit?: number,
    order?: { field: string; after?: string }) {
    // Account, dataset, field names and timestamps are generated by the server.
    const from = explorerIso(interval.from);
    const to = explorerIso(interval.to);
    const firstDate = from.slice(0, 10);
    const lastDate = explorerIso(interval.to - 1n).slice(0, 10);
    const knownPartition = dataset.timestamp === (dataset.category === 'sessions' ? 'sessionendtime' : 'datetime');
    const dateFilter = knownPartition ? "date >= '" + firstDate + "' AND date <= '" + lastDate + "' AND " : '';
    const predicate = dateFilter + dataset.timestamp + " >= '" + from + "' AND " + dataset.timestamp + " < '" + to + "'";
    const after = order?.after ? " AND " + order.field + " > '" + order.after + "'" : '';
    const sort = order ? ' ORDER BY ' + order.field + ' ASC' : '';
    const sql = 'SELECT ' + projection + ' FROM ' + dataset.name + ' WHERE ' + predicate + after + sort + (limit ? ' LIMIT ' + limit : '');
    const rows = await this.request('query/sql', sql, dataset.name);
    if (!Array.isArray(rows)) throw new ExplorerError('Cloudflare returned an invalid log result list.', 'incomplete');
    return rows.map(lowerKeys);
  }

  async count(dataset: ExplorerDataset, interval: ExplorerInterval) {
    const rows = await this.query(dataset, 'COUNT(*) AS observed', interval);
    const count = rows[0]?.observed;
    if (rows.length !== 1 || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
      throw new ExplorerError('Cloudflare returned an invalid count for this log range.', 'incomplete');
    }
    return count;
  }

  read(dataset: ExplorerDataset, interval: ExplorerInterval, limit: number) {
    return this.query(dataset, dataset.fields.join(', '), interval, limit);
  }

  async readDense(dataset: ExplorerDataset, interval: ExplorerInterval, expected: number, beforeQuery: () => void | Promise<void>) {
    // A cursor is safe only when Cloudflare confirms that every event in this second has a distinct key.
    const field = dataset.category === 'dns' ? 'queryid' : dataset.category === 'http' ? 'requestid' : 'sessionid';
    if (!dataset.fields.includes(field) || expected > 20_000) return undefined;
    await beforeQuery();
    const distinct = await this.query(dataset, 'COUNT(DISTINCT ' + field + ') AS observed', interval);
    if (distinct.length !== 1 || distinct[0].observed !== expected) return undefined;
    let after: string | undefined;
    const rows: ExplorerRow[] = [];
    while (rows.length < expected) {
      await beforeQuery();
      const page = await this.query(dataset, dataset.fields.join(', '), interval, targetRows, { field, after });
      if (!page.length || page.length > targetRows || rows.length + page.length > expected) return undefined;
      for (const row of page) {
        const id = row[field];
        if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || (after !== undefined && id <= after)) return undefined;
        after = id;
      }
      rows.push(...page);
    }
    await beforeQuery();
    return await this.count(dataset, interval) === rows.length ? rows : undefined;
  }
}

const targetRows = 1000;

export async function* verifiedExplorerSlices(
  client: Pick<LogExplorerClient, 'count' | 'read'> & Partial<Pick<LogExplorerClient, 'readDense'>>,
  dataset: ExplorerDataset, interval: ExplorerInterval,
  beforeQuery: () => void | Promise<void> = () => undefined,
  order: 'ascending' | 'descending' = 'ascending',
): AsyncGenerator<{ interval: ExplorerInterval; rows: ExplorerRow[] }> {
  await beforeQuery();
  let rows: ExplorerRow[] | undefined;
  let reason = 'Cloudflare returned more log rows than fit in one response.';
  try {
    const count = await client.count(dataset, interval);
    if (count < targetRows) {
      const response = count === 0 ? [] : await client.read(dataset, interval, targetRows);
      if (response.length === count) rows = response;
      else reason = 'Cloudflare row count changed or the log response was truncated.';
    }
  } catch (error) {
    if (!(error instanceof ExplorerError) || error.kind !== 'narrow') throw error;
    reason = error.message;
  }
  if (rows !== undefined) {
    yield { interval, rows };
    return;
  }
  // Gateway datetime is projected at whole-second resolution by Log Explorer.
  const middle = ((interval.from + interval.to) / 2n / nsPerSecond) * nsPerSecond;
  if (middle <= interval.from || middle >= interval.to) {
    if (interval.to - interval.from >= nsPerSecond) {
      const count = await client.count(dataset, interval);
      if (count < 10_000) {
        const response = count ? await client.read(dataset, interval, 10_000) : [];
        if (response.length === count) {
          yield { interval, rows: response };
          return;
        }
      }
      if (count >= 10_000 && client.readDense) {
        const response = await client.readDense(dataset, interval, count, beforeQuery);
        if (response?.length === count) {
          yield { interval, rows: response };
          return;
        }
        reason = count > 20_000
          ? 'Cloudflare has more than 20,000 records in one second; this Log Explorer import cannot verify them. Use Logpush for bulk export.'
          : 'Cloudflare has at least 10,000 records in one second without a verified unique paging key. Use Logpush for bulk export.';
      }
    }
    throw new ExplorerError(reason + ' Unable to split ' + explorerIso(interval.from) + ' through ' + explorerIso(interval.to) + '.', 'incomplete');
  }
  const halves = [{ from: interval.from, to: middle }, { from: middle, to: interval.to }];
  for (const half of order === 'ascending' ? halves : halves.reverse()) {
    yield* verifiedExplorerSlices(client, dataset, half, beforeQuery, order);
  }
}
