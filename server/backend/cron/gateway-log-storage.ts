import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { CloudflareDNSLog, CloudflareHTTPLog, CloudflareNetworkLog } from '../cloudflare/cloudflare.types';
import type { PrismaService } from '../prisma.service';
import type { GatewayImportCategory } from '../shared/types';
import { gatewayLogRetentionCutoff, gatewayLogTableNames } from '../logs/gateway-log-retention';
import { invalidateDnsRankingHours } from '../logs/gateway-dns-ranking-store';

export interface LogWriteCounts {
  inserted: number;
  duplicates: number;
  expired: number;
}

export class GatewayLogStorageError extends Error {}

type LogRow = Record<string, string | number | bigint | boolean | Date | null | undefined>;
type DatedLogRow = LogRow & { datetime: Date };
const maxSqlParameters = 900;

export async function saveGatewayLogCheckpoint(
  prisma: Pick<PrismaService, '$executeRaw'>, accountId: string, category: GatewayImportCategory, windowEnd: Date, completedAt: Date,
) {
  try {
    await prisma.$executeRaw`
      INSERT INTO "GatewayLogCheckpoint" ("accountId", "category", "windowEnd", "lastSuccessfulFetchAt")
      VALUES (${accountId.toLowerCase()}, ${category}, ${windowEnd.toISOString()}, ${completedAt.toISOString()})
      ON CONFLICT ("accountId", "category") DO UPDATE SET
        "windowEnd" = excluded."windowEnd", "lastSuccessfulFetchAt" = excluded."lastSuccessfulFetchAt"
      WHERE excluded."windowEnd" > "GatewayLogCheckpoint"."windowEnd"
         OR (excluded."windowEnd" = "GatewayLogCheckpoint"."windowEnd"
             AND excluded."lastSuccessfulFetchAt" > "GatewayLogCheckpoint"."lastSuccessfulFetchAt")
    `;
  } catch (error) {
    throw new GatewayLogStorageError('SQLite could not record the successful import checkpoint.', { cause: error });
  }
}

export function saveDnsPage(prisma: PrismaService, logs: CloudflareDNSLog[], accountId: string) {
  return insertLogs(prisma, gatewayLogTableNames.dns, 'query_id', logs.map(dnsRow), accountId);
}

export function saveNetworkPage(prisma: PrismaService, logs: CloudflareNetworkLog[], accountId: string) {
  return insertLogs(prisma, gatewayLogTableNames.network, 'session_id', logs.map(networkRow), accountId);
}

export function saveHttpPage(prisma: PrismaService, logs: CloudflareHTTPLog[], accountId: string) {
  return insertLogs(prisma, gatewayLogTableNames.http, 'request_id', logs.map(httpRow), accountId);
}

async function insertLogs(
  prisma: PrismaService, table: string, eventKey: string, sourceRows: DatedLogRow[], accountId: string,
): Promise<LogWriteCounts> {
  const cutoff = gatewayLogRetentionCutoff();
  const sourceAccountId = accountId.toLowerCase();
  const rows: LogRow[] = sourceRows.map(row => ({
    ...row, sourceAccountId, eventTimeMs: BigInt(row.datetime.getTime()),
  })).filter(row => row.eventTimeMs >= cutoff);
  const expired = sourceRows.length - rows.length;
  if (!rows.length) return { inserted: 0, duplicates: 0, expired };
  // Column names come from the fixed mappings below. Provider values are always bound parameters.
  const fields = ['id', ...Object.keys(rows[0])];
  const columns = Prisma.join(fields.map(identifier));
  const tableName = identifier(table);
  const batchSize = Math.floor(maxSqlParameters / fields.length);
  let inserted: number;
  try {
    inserted = await prisma.$transaction(async tx => {
      let count = 0;
      const dnsEventTimes: bigint[] = [];
      for (let offset = 0; offset < rows.length; offset += batchSize) {
        const values = rows.slice(offset, offset + batchSize).map(row => {
          const eventId = row[eventKey];
          if (typeof eventId !== 'string' || !eventId.trim()) throw new GatewayLogStorageError('A log entry is missing its Cloudflare event ID.');
          const data = fields.slice(1).map(key => sqliteValue(row[key], key));
          const id = createHash('sha256').update(JSON.stringify([table, sourceAccountId, eventId])).digest('base64url');
          return Prisma.sql`(${Prisma.join([id, ...data])})`;
        });
        const insert = Prisma.sql`
          INSERT INTO ${tableName} (${columns})
          VALUES ${Prisma.join(values)}
          ON CONFLICT ("id") DO NOTHING
        `;
        if (table === gatewayLogTableNames.dns) {
          const insertedRows = await tx.$queryRaw<{ eventTimeMs: bigint }[]>`${insert} RETURNING "eventTimeMs"`;
          count += insertedRows.length;
          for (const { eventTimeMs } of insertedRows) dnsEventTimes.push(eventTimeMs);
        } else {
          count += await tx.$executeRaw(insert);
        }
      }
      await invalidateDnsRankingHours(tx, sourceAccountId, dnsEventTimes);
      return count;
    }, { maxWait: 10_000, timeout: 30_000 });
  } catch (error) {
    if (error instanceof GatewayLogStorageError) throw error;
    throw new GatewayLogStorageError('SQLite could not save this log page.', { cause: error });
  }
  return { inserted, duplicates: rows.length - inserted, expired };
}

function identifier(name: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('Invalid log schema identifier.');
  return Prisma.raw(`"${name}"`);
}

function sqliteValue(value: LogRow[string], field: string) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return Number(value);
  if (value == null || typeof value === 'string' || typeof value === 'bigint' ||
      (typeof value === 'number' && Number.isFinite(value))) return value ?? null;
  throw new GatewayLogStorageError(`A log entry has an invalid ${field} value.`);
}

function eventDate(seconds: number) {
  const date = new Date(seconds * 1000);
  if (typeof seconds !== 'number' || !Number.isFinite(date.getTime())) {
    throw new GatewayLogStorageError('A log entry has an invalid timestamp.');
  }
  return date;
}

function dnsRow(log: CloudflareDNSLog) {
  return {
    query: log.query,
    query_type: log.query_type,
    policy_uuid: log.policy_uuid,
    location_uuid: log.location_uuid,
    source_ip: log.source_ip,
    destination_ip: log.destination_ip,
    destination_port: log.destination_port,
    protocol: log.protocol,
    datetime: eventDate(log.datetime),
    decision: log.decision,
    blocked: log.blocked,
    overridden: log.overridden,
    query_category_ids: JSON.stringify(log.query_category_ids || []),
    initial_category_ids: JSON.stringify(log.initial_category_ids || []),
    cname_category_ids: JSON.stringify(log.cname_category_ids || []),
    rdata: JSON.stringify(log.rdata || []),
    email: log.email,
    user_id: log.user_id,
    device_id: log.device_id,
    dnssec_validation_disabled: log.dnssec_validation_disabled,
    ede_errors: JSON.stringify(log.ede_errors || []),
    src_country: log.src_country,
    tenant_configuration_account_id: log.tenant_configuration_account_id,
    host_application_id: log.host_application_id,
    rcode: log.rcode,
    time_zone_inferred_method: log.time_zone_inferred_method,
    custom_resolver_address: log.custom_resolver_address,
    custom_resolver_response: log.custom_resolver_response,
    custom_resolver_time_in_ms: log.custom_resolver_time_in_ms,
    custom_resolver_rule_uuid: log.custom_resolver_rule_uuid,
    is_response_cached: log.is_response_cached,
    colo_id: log.colo_id,
    metal_id: log.metal_id,
    resolved_ips: JSON.stringify(log.resolved_ips || []),
    authoritative_nameserver_ips: JSON.stringify(log.authoritative_nameserver_ips || []),
    doh_subdomain: log.doh_subdomain,
    dot_subdomain: log.dot_subdomain,
    resolved_country_codes: JSON.stringify(log.resolved_country_codes || []),
    resolved_continent_codes: JSON.stringify(log.resolved_continent_codes || []),
    src_country_code: log.src_country_code,
    src_continent_code: log.src_continent_code,
    cnames: JSON.stringify(log.cnames || []),
    query_id: log.query_id,
    resolver_rule_id: log.resolver_rule_id,
    internal_dns_rcode: log.internal_dns_rcode,
    internal_dns_time_in_ms: log.internal_dns_time_in_ms,
    redirect_target_uri: log.redirect_target_uri,
    registration_id: log.registration_id,
    query_application_ids: JSON.stringify(log.query_application_ids || []),
    matched_tunnel_type: log.matched_tunnel_type,
    response_time_ms: log.response_time_ms
  };
}

function networkRow(log: CloudflareNetworkLog) {
  return {
    session_id: log.session_id,
    datetime: eventDate(log.datetime),
    account_id: log.account_id,
    user_id: log.user_id,
    device_id: log.device_id,
    virtual_network_id: log.virtual_network_id,
    rule_id: log.rule_id,
    action: log.action,
    action_name: log.action_name,
    source_ip: log.source_ip,
    source_internal_ip: log.source_internal_ip,
    source_port: log.source_port,
    destination_ip: log.destination_ip,
    destination_port: log.destination_port,
    override_ip: log.override_ip,
    override_port: log.override_port,
    transport: log.transport,
    email: log.email,
    sni: log.sni,
    last_authenticated_at: eventDate(log.last_authenticated_at ?? 0),
    src_country: log.src_country,
    dst_country: log.dst_country,
    src_continent: log.src_continent,
    dst_continent: log.dst_continent,
    proxy_endpoint: log.proxy_endpoint,
    detected_protocol: log.detected_protocol,
    access_app_auds: JSON.stringify(log.access_app_auds || []),
    colo_id: log.colo_id,
    metal_id: log.metal_id,
    application_ids: JSON.stringify(log.application_ids || []),
    category_ids: JSON.stringify(log.category_ids || []),
    redirect_target_uri: log.redirect_target_uri,
    registration_id: log.registration_id
  };
}

function httpRow(log: CloudflareHTTPLog) {
  return {
    session_id: log.session_id,
    datetime: eventDate(log.datetime),
    request_id: log.request_id,
    account_id: log.account_id,
    user_id: log.user_id,
    email: log.email,
    device_id: log.device_id,
    rule_id: log.rule_id,
    action: log.action,
    action_name: log.action_name,
    is_isolated: log.is_isolated,
    http_host: log.http_host,
    http_method: log.http_method,
    http_method_name: log.http_method_name,
    http_version: log.http_version,
    http_version_name: log.http_version_name,
    http_status_code: log.http_status_code,
    url: log.url,
    referer: log.referer,
    user_agent: log.user_agent,
    source_ip: log.source_ip,
    source_internal_ip: log.source_internal_ip,
    source_port: log.source_port,
    destination_ip: log.destination_ip,
    destination_port: log.destination_port,
    uploaded_file_names: JSON.stringify(log.uploaded_file_names || []),
    downloaded_file_names: JSON.stringify(log.downloaded_file_names || []),
    upload_matched_dlp_profiles: JSON.stringify(log.upload_matched_dlp_profiles || []),
    download_matched_dlp_profiles: JSON.stringify(log.download_matched_dlp_profiles || []),
    upload_matched_dlp_profileEntries: JSON.stringify(log.upload_matched_dlp_profileEntries || []),
    download_matched_dlp_profileEntries: JSON.stringify(log.download_matched_dlp_profileEntries || []),
    dlp_match_context: log.dlp_match_context,
    dlp_match_context_parsed: log.dlp_match_context_parsed,
    file_info: JSON.stringify(log.file_info || { f: [] }),
    blocked_file_name: log.blocked_file_name,
    blocked_file_type: log.blocked_file_type,
    blocked_file_hash: log.blocked_file_hash,
    blocked_file_size: log.blocked_file_size,
    blocked_file_reason: log.blocked_file_reason,
    added_headers: JSON.stringify(log.added_headers || []),
    last_authenticated_at: eventDate(log.last_authenticated_at ?? 0),
    request_antivirus_scanned: log.request_antivirus_scanned,
    response_antivirus_scanned: log.response_antivirus_scanned,
    quarantined: log.quarantined,
    src_country: log.src_country,
    dst_country: log.dst_country,
    src_continent: log.src_continent,
    dst_continent: log.dst_continent,
    proxy_endpoint: log.proxy_endpoint,
    untrusted_cert_action: log.untrusted_cert_action,
    access_app_aud: log.access_app_aud,
    colo_id: log.colo_id,
    metal_id: log.metal_id,
    application_ids: JSON.stringify(log.application_ids || []),
    application_type_ids: JSON.stringify(log.application_type_ids || []),
    category_ids: JSON.stringify(log.category_ids || []),
    virtual_network_id: log.virtual_network_id,
    forensic_copy_status: log.forensic_copy_status,
    redirect_target_uri: log.redirect_target_uri,
    registration_id: log.registration_id,
    gen_ai_prompt_request: log.gen_ai_prompt_request,
    gen_ai_prompt_response: log.gen_ai_prompt_response,
    gen_ai_conversation: log.gen_ai_conversation,
    application_statuses: JSON.stringify(log.application_statuses || []),
    app_control_info: JSON.stringify(log.app_control_info ?? null),
    upload_matched_dlp_data_classes: JSON.stringify(log.upload_matched_dlp_data_classes || []),
    download_matched_dlp_data_classes: JSON.stringify(log.download_matched_dlp_data_classes || []),
    upload_matched_dlp_data_tags: JSON.stringify(log.upload_matched_dlp_data_tags || []),
    download_matched_dlp_data_tags: JSON.stringify(log.download_matched_dlp_data_tags || []),
    upload_matched_dlp_sensitivity_levels: JSON.stringify(log.upload_matched_dlp_sensitivity_levels || []),
    download_matched_dlp_sensitivity_levels: JSON.stringify(log.download_matched_dlp_sensitivity_levels || [])
  };
}
