import { createHash } from 'node:crypto';
import { ExplorerError, explorerIso, explorerTimestamp, nanosecondsPerMs,
  type ExplorerDataset, type ExplorerInterval, type ExplorerRow } from './log-explorer';

type Field = string | number | bigint | boolean | null;
type Fields = Record<string, Field>;
export type ExplorerRecord = Fields & { id: string; eventTimeMs: bigint };
const maxSqliteInteger = 9_223_372_036_854_775_807n;
const maxPrismaInt = 2_147_483_647;

function badField(name: string): never {
  throw new ExplorerError('Cloudflare returned an invalid value for ' + name + '.', 'incomplete');
}

function text(row: ExplorerRow, field: string) {
  const value = row[field];
  if (value == null) return null;
  if (typeof value !== 'string') return badField(field);
  return value;
}

function int(row: ExplorerRow, field: string) {
  const value = row[field];
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > maxPrismaInt) return badField(field);
  return value;
}

function bytes(row: ExplorerRow, field: string) {
  const value = row[field];
  if (value == null) return null;
  const integer = typeof value === 'bigint' ? value :
    typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : null;
  if (integer === null || integer < 0n || integer > maxSqliteInteger) return badField(field);
  return integer;
}

function bool(row: ExplorerRow, field: string) {
  const value = row[field];
  if (value == null) return null;
  if (typeof value !== 'boolean') return badField(field);
  return value;
}

function array(row: ExplorerRow, field: string, element: 'number' | 'string') {
  const value = row[field];
  if (value == null) return null;
  if (!Array.isArray(value) || value.some(item => typeof item !== element ||
      (element === 'number' && (!Number.isSafeInteger(item) || item < 0)))) return badField(field);
  return JSON.stringify(value);
}

export function sanitizeExplorerUrl(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin + url.pathname : null;
  } catch {
    return null;
  }
}

function sourceDate(row: ExplorerRow, field: string) {
  const value = row[field];
  if (value == null || value === '') return null;
  return explorerTimestamp(value) ?? badField(field);
}

function mapDns(row: ExplorerRow): Fields {
  const queryType = int(row, 'querytype');
  return {
    query_id: text(row, 'queryid'),
    query: text(row, 'queryname'),
    policy_uuid: text(row, 'policyid'),
    decision: text(row, 'resolverdecision'),
    query_type: text(row, 'querytypename') || (queryType === null ? null : String(queryType)),
    queryTypeCode: queryType,
    protocol: text(row, 'protocol'),
    src_country: text(row, 'srcipcountrycode'),
    query_application_ids: array(row, 'queryapplicationids', 'number'),
    query_category_ids: array(row, 'querycategoryids', 'number'),
    matchedCategoryIds: array(row, 'matchedcategoryids', 'number'),
    rcode: int(row, 'rcode'),
    response_time_ms: int(row, 'responsetimems'),
    is_response_cached: bool(row, 'isresponsecached'),
    resolved_ips: array(row, 'resolvedips', 'string'),
  };
}

function mapNetwork(row: ExplorerRow): Fields {
  return {
    sni: text(row, 'sni'),
    destination_port: int(row, 'destinationport'),
    source_port: int(row, 'sourceport'),
    detected_protocol: text(row, 'detectedprotocol'),
    transport: text(row, 'transportprotocol'),
    onramp: text(row, 'onramp'),
    offramp: text(row, 'offramp'),
    virtual_network_id: text(row, 'virtualnetworkid'),
  };
}

function mapHttp(row: ExplorerRow): Fields {
  return {
    request_id: text(row, 'requestid'),
    http_host: text(row, 'httphost'),
    destination_port: int(row, 'destinationport'),
    http_method_name: text(row, 'httpmethod'),
    http_version_name: text(row, 'httpversion'),
    http_status_code: int(row, 'httpstatuscode'),
    url: sanitizeExplorerUrl(text(row, 'url')),
    user_agent: text(row, 'useragent'),
    access_app_aud: text(row, 'privateappaud'),
    offramp: text(row, 'offramp'),
  };
}

function mapSessions(row: ExplorerRow): Fields {
  const start = sourceDate(row, 'sessionstarttime');
  const end = sourceDate(row, 'sessionendtime');
  return {
    sessionId: text(row, 'sessionid'),
    sessionStart: start === null ? null : explorerIso(start),
    sessionEnd: end === null ? null : explorerIso(end),
    sessionEndMs: end === null ? null : end / nanosecondsPerMs,
    durationMs: start !== null && end !== null && end >= start ? (end - start) / nanosecondsPerMs : null,
    userId: text(row, 'userid'),
    email: text(row, 'email'),
    deviceId: text(row, 'deviceid'),
    deviceName: text(row, 'devicename'),
    bytesSent: bytes(row, 'bytessent'),
    bytesReceived: bytes(row, 'bytesreceived'),
    originIp: text(row, 'originip'),
    originPort: int(row, 'originport'),
    resolvedFqdn: text(row, 'resolvedfqdn'),
    sni: text(row, 'sni'),
    protocol: text(row, 'protocol'),
    detectedProtocol: text(row, 'detectedprotocol'),
    onrampType: text(row, 'onramptype'),
    offramp: text(row, 'offramp'),
    destinationTunnelId: text(row, 'destinationtunnelid'),
    destinationReplicaId: text(row, 'destinationreplicaid'),
    egressRuleId: text(row, 'egressruleid'),
    egressRuleName: text(row, 'egressrulename'),
    connectionCloseReason: text(row, 'connectionclosereason'),
    clientTcpHandshakeMs: int(row, 'clienttcphandshakedurationms'),
    clientTlsHandshakeMs: int(row, 'clienttlshandshakedurationms'),
    originTlsHandshakeMs: int(row, 'origintlshandshakedurationms'),
    originTlsCertificateValidation: text(row, 'origintlscertificatevalidationresult'),
    ruleEvaluationMs: int(row, 'ruleevaluationdurationms'),
  };
}

export function mapExplorerRecords(dataset: ExplorerDataset, accountId: string, interval: ExplorerInterval, rows: ExplorerRow[]) {
  const seen = new Map<string, number>();
  const importedAt = new Date().toISOString();
  return rows.map(row => {
    const timestamp = sourceDate(row, dataset.timestamp);
    if (timestamp === null) throw new ExplorerError('Cloudflare returned a missing or invalid primary log timestamp.', 'incomplete');
    if (timestamp < interval.from || timestamp >= interval.to) {
      throw new ExplorerError('A Cloudflare log timestamp falls outside the requested range.', 'incomplete');
    }
    const sourceDatetime = explorerIso(timestamp);
    const eventTimeMs = timestamp / nanosecondsPerMs;
    const base = { sourceAccountId: accountId, sourceDatetime, eventTimeMs, importedAt };
    const { category } = dataset;
    let mapped: Fields;
    let identity: Field[];
    if (category === 'sessions') {
      mapped = mapSessions(row);
      identity = [mapped.sessionId, mapped.sessionStart, mapped.sessionEnd, mapped.bytesSent, mapped.bytesReceived,
        mapped.originIp, mapped.originPort, mapped.protocol, mapped.connectionCloseReason];
    } else {
      const common = {
        ...base, datetime: new Date(Number(eventTimeMs)).toISOString(), logSource: 'log_explorer',
        email: text(row, 'email'), user_id: text(row, 'userid'), device_id: text(row, 'deviceid'),
        loggedDeviceName: text(row, 'devicename'), loggedPolicyName: text(row, 'policyname'),
      };
      if (category === 'dns') {
        mapped = { ...common, ...mapDns(row) };
        identity = [mapped.query_id, mapped.query, mapped.queryTypeCode, mapped.decision, mapped.policy_uuid];
      } else {
        mapped = {
          ...common, account_id: accountId, session_id: text(row, 'sessionid'), rule_id: text(row, 'policyid'),
          action_name: text(row, 'action'), destination_ip: text(row, 'destinationip'),
          src_country: text(row, 'sourceipcountrycode'), dst_country: text(row, 'destinationipcountrycode'),
          application_ids: array(row, 'applicationids', 'number'), category_ids: array(row, 'categoryids', 'number'),
          ...(category === 'network' ? mapNetwork(row) : mapHttp(row)),
        };
        identity = [mapped.session_id, mapped.action_name, mapped.rule_id, mapped.destination_ip,
          ...(category === 'network' ? [mapped.destination_port, mapped.sni, mapped.transport] :
            [mapped.request_id, mapped.http_host, mapped.http_method_name, text(row, 'url')])];
      }
    }
    const hash = createHash('sha256').update(JSON.stringify(
      [accountId, dataset.name, sourceDatetime, ...identity], (_key, value) => typeof value === 'bigint' ? value.toString() : value,
    )).digest('base64url');
    // A complete time slice contains all rows sharing a timestamp, including identical projections.
    const ordinal = category === 'sessions' && mapped.sessionId ? 0 : seen.get(hash) ?? 0;
    seen.set(hash, ordinal + 1);
    return { ...base, ...mapped, id: 'le1_' + hash + '_' + ordinal, eventTimeMs } as ExplorerRecord;
  });
}
