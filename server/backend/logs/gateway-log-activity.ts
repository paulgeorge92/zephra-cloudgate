import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import type {
  GatewayLogAction, GatewayLogCategory, GatewayLogDetailValue, GatewayLogEvent, GatewayLogEventDetail,
  GatewayLogEventPage, GatewayLogFilters, GatewayLogGroupMode, GatewayLogInsights,
} from '../shared/types';
import { gatewayLogRetentionCutoff, gatewayLogTableNames } from './gateway-log-retention';
import { gatewayActionSql } from './gateway-log-actions';
import type { GatewayLogRange } from './gateway-log-range';
import { gatewayLogFilterSql } from './gateway-log-filters';
import { gatewayGroupSql, queryGatewayGroups } from './gateway-log-groups';

const eventPageSize = 50;
const insightPageSize = 10;
const dayMs = 86_400_000;
const maxDateMs = 8_640_000_000_000_000n;

function cursorData(cursor: string) {
  if (typeof cursor !== 'string' || !/^[\w-]{1,640}$/.test(cursor)) throw new BadRequestException('Invalid log cursor.');
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
  } catch {
    throw new BadRequestException('Invalid log cursor.');
  }
}

function encodeCursor(values: (string | number)[]) {
  return Buffer.from(JSON.stringify(values)).toString('base64url');
}

function eventCursor(category: GatewayLogCategory, cursor: string) {
  const values = cursorData(cursor);
  if (!Array.isArray(values) || values.length !== 3 || values[0] !== category ||
    typeof values[1] !== 'string' || !/^-?\d{1,16}$/.test(values[1]) ||
    typeof values[2] !== 'string' || !/^[\w-]{1,128}$/.test(values[2])) {
    throw new BadRequestException('Invalid Gateway event cursor.');
  }
  const time = BigInt(values[1]);
  if (time < -maxDateMs || time > maxDateMs) throw new BadRequestException('Invalid Gateway event cursor.');
  return { time, id: values[2] as string };
}

function userCursor(cursor: string, from: number, to: number) {
  const values = cursorData(cursor);
  if (!Array.isArray(values) || values.length !== 4 || values[0] !== from || values[1] !== to ||
    !Number.isSafeInteger(values[2]) || values[2] < 1 || typeof values[3] !== 'string' ||
    !values[3].length || values[3].length > 254) return null;
  return { uniqueHosts: values[2] as number, email: values[3] as string };
}

const eventFields = {
  dns: Prisma.sql`"query" AS "hostname", "query_type" AS "queryType", "protocol", "rcode" AS "responseCode", "policy_uuid" AS "policyId"`,
  network: Prisma.sql`"sni" AS "hostname", "transport" AS "protocol", "destination_ip" AS "destinationIp",
    "destination_port" AS "destinationPort", "detected_protocol" AS "detectedProtocol", "rule_id" AS "policyId"`,
  http: Prisma.sql`"http_host" AS "hostname", "http_method_name" AS "method", "http_status_code" AS "status",
    "http_version_name" AS "version", "url", "rule_id" AS "policyId"`,
};

interface StoredEvent {
  id: string;
  eventTime: string;
  email: string | null;
  decision: GatewayLogAction;
  policyId: string | null;
  policyName: string | null;
  deviceId: string | null;
  deviceName: string | null;
  country: string | null;
  hostname: string | null;
  queryType: string | null;
  protocol: string | null;
  destinationIp: string | null;
  destinationPort: number | null;
  method: string | null;
  status: number | null;
  responseCode: number | null;
  detectedProtocol: string | null;
  url: string | null;
  version: string | null;
}

function displayHost(value: string | null) {
  const host = value?.trim();
  return host && /^[\p{L}\p{N}._:[\]-]{1,255}$/u.test(host) ? host : null;
}

function displayUrl(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin + url.pathname : null;
  } catch {
    return null;
  }
}

function displayEvent(category: GatewayLogCategory, row: StoredEvent): GatewayLogEvent {
  const event = {
    id: row.id,
    observedAt: new Date(Number(row.eventTime)).toISOString(),
    email: row.email?.trim() || null,
    decision: row.decision,
    policyId: row.policyId?.trim() || null,
    deviceId: row.deviceId?.trim() || null,
    country: row.country?.trim() || null,
    ...(row.policyName?.trim() ? { policyName: row.policyName.trim() } : {}),
    ...(row.deviceName?.trim() ? { deviceName: row.deviceName.trim() } : {}),
  };
  const hostname = displayHost(row.hostname);
  switch (category) {
    case 'dns':
      return { ...event, category, name: hostname, queryType: row.queryType?.trim() || null, protocol: row.protocol?.trim() || null, responseCode: row.responseCode };
    case 'network':
      return {
        ...event, category, hostname, protocol: row.protocol?.trim() || null,
        detectedProtocol: row.detectedProtocol?.trim() || null,
        destinationIp: row.destinationIp?.trim() || null, destinationPort: row.destinationPort,
      };
    case 'http':
      return {
        ...event, category, hostname, url: displayUrl(row.url), method: row.method?.trim() || null,
        status: row.status || null, version: row.version?.trim() || null,
      };
  }
}

function eventSelection(category: GatewayLogCategory) {
  return Prisma.sql`"id", CAST("eventTimeMs" AS TEXT) AS "eventTime", "email", "src_country" AS "country",
    "device_id" AS "deviceId", "loggedDeviceName" AS "deviceName", "loggedPolicyName" AS "policyName",
    ${gatewayActionSql(category)} AS "decision", ${eventFields[category]}`;
}

interface EventSelection {
  range?: GatewayLogRange;
  filters?: GatewayLogFilters;
  group?: { mode: GatewayLogGroupMode; key: string };
}

async function selectGatewayEvents(
  prisma: PrismaService, accountId: string, category: GatewayLogCategory, { range, filters, group }: EventSelection,
  limit: number, cursor?: string,
) {
  const table = Prisma.raw(`"${gatewayLogTableNames[category]}"`);
  const position = cursor === undefined ? null : eventCursor(category, cursor);
  const pageFilter = position
    ? Prisma.sql`AND ("eventTimeMs", "id") < (${position.time}, ${position.id})`
    : Prisma.empty;
  const dateFilter = range
    ? Prisma.sql`AND "eventTimeMs" >= ${BigInt(range.start)} AND "eventTimeMs" < ${BigInt(range.end)}`
    : Prisma.empty;
  const groupFilter = group ? Prisma.sql`AND ${gatewayGroupSql(category, group.mode)} = ${group.key}` : Prisma.empty;
  const query = Prisma.sql`
    SELECT ${eventSelection(category)}
    FROM ${table}
    WHERE "sourceAccountId" = ${accountId} AND "eventTimeMs" >= ${gatewayLogRetentionCutoff()}
      AND "eventTimeMs" <= ${maxDateMs} ${pageFilter} ${dateFilter} ${gatewayLogFilterSql(category, filters)} ${groupFilter}
    ORDER BY "eventTimeMs" DESC, "id" DESC
    LIMIT ${limit}
  `;
  return group ? queryGatewayGroups<StoredEvent>(prisma, query) : prisma.$queryRaw<StoredEvent[]>(query);
}

export async function readGatewayEvents(
  prisma: PrismaService, accountId: string, category: GatewayLogCategory, cursor?: string, range?: GatewayLogRange,
  filters?: GatewayLogFilters, group?: EventSelection['group'],
): Promise<GatewayLogEventPage> {
  const rows = await selectGatewayEvents(prisma, accountId, category, { range, filters, group }, eventPageSize + 1, cursor);
  const visible = rows.slice(0, eventPageSize);
  const last = visible.at(-1);
  return {
    events: visible.map(row => displayEvent(category, row)),
    nextCursor: rows.length > eventPageSize && last ? encodeCursor([category, last.eventTime, last.id]) : null,
  };
}

export async function readGatewayExportEvents(
  prisma: PrismaService, accountId: string, category: GatewayLogCategory, selection: EventSelection, limit: number,
) {
  const rows = await selectGatewayEvents(prisma, accountId, category, selection, limit + 1);
  if (rows.length > limit) {
    throw new BadRequestException(`This export exceeds ${limit.toLocaleString('en-US')} rows. Narrow the filters or date range and try again.`);
  }
  return rows.map(row => displayEvent(category, row));
}

export async function readGatewayEventDetail(
  prisma: PrismaService, accountId: string, category: GatewayLogCategory, id: string,
): Promise<GatewayLogEventDetail> {
  if (!/^[\w-]{1,128}$/.test(id)) throw new BadRequestException('Invalid Gateway event ID.');
  const table = Prisma.raw(`"${gatewayLogTableNames[category]}"`);
  const where = { id, sourceAccountId: accountId, eventTimeMs: { gte: gatewayLogRetentionCutoff(), lte: maxDateMs } };
  const raw = await prisma.$queryRaw<StoredEvent[]>`
    SELECT ${eventSelection(category)} FROM ${table}
    WHERE "id" = ${id} AND "sourceAccountId" = ${accountId}
      AND "eventTimeMs" >= ${where.eventTimeMs.gte} AND "eventTimeMs" <= ${maxDateMs}
  `;
  if (!raw[0]) throw new NotFoundException('Gateway event is unavailable.');
  const fields = category === 'dns' ? await prisma.cloudflareDNSLog.findFirst({ where }) :
    category === 'network' ? await prisma.cloudflareNetworkLog.findFirst({ where }) :
      await prisma.cloudflareHTTPLog.findFirst({ where });
  if (!fields) throw new NotFoundException('Gateway event is unavailable.');
  const visibleFields = Object.fromEntries(Object.entries(fields)
    .filter(([field]) => !['id', 'sourceAccountId', 'eventTimeMs'].includes(field)));
  visibleFields.datetime = new Date(Number(raw[0].eventTime));
  return {
    event: displayEvent(category, raw[0]),
    fields: JSON.parse(JSON.stringify(visibleFields, (_, value) => typeof value === 'bigint' ? value.toString() : value)) as Record<string, GatewayLogDetailValue>,
  };
}

function insightPeriod(end: Date | undefined, cutoff: bigint) {
  if (!end || end.getTime() - dayMs < Number(cutoff)) return null;
  const start = new Date(end.getTime() - dayMs);
  return { from: start.toISOString(), to: end.toISOString(), startMs: start.getTime(), endMs: end.getTime() };
}

type Period = NonNullable<ReturnType<typeof insightPeriod>>;

export async function readDnsInsights(prisma: PrismaService, accountId: string, period: Period) {
  const { from, to, startMs, endMs } = period;
  const range = Prisma.sql`"sourceAccountId" = ${accountId}
    AND "eventTimeMs" >= ${BigInt(startMs)} AND "eventTimeMs" < ${BigInt(endMs)}`;
  const [blocked, names] = await prisma.$transaction([
    prisma.$queryRaw<{ queries: bigint }[]>`
      SELECT COUNT(*) AS "queries" FROM "CloudflareDNSLog" WHERE ${range} AND ${gatewayActionSql('dns')} = 'Block'
    `,
    prisma.$queryRaw<{ name: string; queries: bigint }[]>`
      WITH names AS (
        SELECT CASE WHEN trim("query") = '.' THEN '.' ELSE lower(rtrim(trim("query"), '.')) END AS "name"
        FROM "CloudflareDNSLog" WHERE ${range}
      )
      SELECT "name", COUNT(*) AS "queries" FROM names
      WHERE length("name") BETWEEN 1 AND 253 AND "name" NOT GLOB '*[^a-z0-9_.-]*'
      GROUP BY "name" ORDER BY "queries" DESC, "name" LIMIT 10
    `,
  ]);
  return {
    from, to, blockedQueries: Number(blocked[0].queries),
    topNames: names.map(({ name, queries }) => ({ name, queries: Number(queries) })),
  };
}

export async function readHttpInsights(prisma: PrismaService, accountId: string, period: Period, cursor?: string, filters?: GatewayLogFilters) {
  const { from, to, startMs, endMs } = period;
  const position = cursor === undefined ? null : userCursor(cursor, startMs, endMs);
  const pageFilter = position
    ? Prisma.sql`WHERE "uniqueHosts" < ${position.uniqueHosts}
      OR ("uniqueHosts" = ${position.uniqueHosts} AND "email" > ${position.email})`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<{ email: string; uniqueHosts: bigint }[]>`
    WITH requests AS (
      SELECT lower(trim("email")) AS "email", lower(trim("http_host")) AS "authority"
      FROM "CloudflareHTTPLog"
      WHERE "sourceAccountId" = ${accountId}
        AND "eventTimeMs" >= ${BigInt(startMs)} AND "eventTimeMs" < ${BigInt(endMs)}
        AND ${gatewayActionSql('http')} = 'Allow'
        ${gatewayLogFilterSql('http', filters)}
    ), parts AS (
      SELECT "email",
        CASE
          WHEN "authority" LIKE '[%]%' THEN instr("authority", ']')
          WHEN instr("authority", ':') > 0 THEN instr("authority", ':') - 1
          ELSE length("authority")
        END AS "hostLength", "authority"
      FROM requests
      WHERE length("email") BETWEEN 1 AND 254
    ), hosts AS (
      SELECT "email", rtrim(substr("authority", 1, "hostLength"), '.') AS "host",
        substr("authority", "hostLength" + 1) AS "port"
      FROM parts
    ), users AS (
      SELECT "email", COUNT(DISTINCT "host") AS "uniqueHosts"
      FROM hosts
      WHERE length("host") BETWEEN 1 AND 253
        AND ("host" NOT GLOB '*[^a-z0-9_.-]*' OR
             ("host" LIKE '[%:%]' AND substr("host", 2, length("host") - 2) NOT GLOB '*[^0-9a-f:.]*'))
        AND ("port" = '' OR ("port" LIKE ':_%' AND substr("port", 2) NOT GLOB '*[^0-9]*'))
      GROUP BY "email"
    )
    SELECT "email", "uniqueHosts" FROM users ${pageFilter}
    ORDER BY "uniqueHosts" DESC, "email" LIMIT ${insightPageSize + 1}
  `;
  const users = rows.slice(0, insightPageSize).map(row => ({ email: row.email, uniqueHosts: Number(row.uniqueHosts) }));
  const last = users.at(-1);
  return {
    from, to, users,
    nextCursor: rows.length > insightPageSize && last ? encodeCursor([startMs, endMs, last.uniqueHosts, last.email]) : null,
  };
}

export async function readGatewayInsights(prisma: PrismaService, accountId: string, cursor?: string): Promise<GatewayLogInsights> {
  const checkpoints = await prisma.gatewayLogCheckpoint.findMany({
    where: { accountId, category: { in: ['dns', 'http'] } },
    select: { category: true, windowEnd: true },
  });
  const cutoff = gatewayLogRetentionCutoff();
  const dnsPeriod = insightPeriod(checkpoints.find(checkpoint => checkpoint.category === 'dns')?.windowEnd, cutoff);
  const httpPeriod = insightPeriod(checkpoints.find(checkpoint => checkpoint.category === 'http')?.windowEnd, cutoff);
  const [dns, http] = await Promise.all([
    dnsPeriod ? readDnsInsights(prisma, accountId, dnsPeriod) : null,
    httpPeriod ? readHttpInsights(prisma, accountId, httpPeriod, cursor) : null,
  ]);
  return { dns, http };
}
