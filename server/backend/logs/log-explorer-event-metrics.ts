import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import type { GatewayLogCategory, GatewayLogFilters } from '../shared/types';
import { gatewayLogFilterSql } from './gateway-log-filters';
import type { GatewayLogRange } from './gateway-log-range';
import { gatewayLogTableNames } from './gateway-log-retention';

// Each grouping is evaluated at the original event grain. A single event can match several categories.
export async function readGatewayEventMetrics(
  prisma: PrismaService, accountId: string, category: GatewayLogCategory, range: GatewayLogRange, filters: GatewayLogFilters,
) {
  const table = Prisma.raw('"' + gatewayLogTableNames[category] + '"');
  const dimensions = category === 'dns' ? {
    responseCode: Prisma.sql`CAST("rcode" AS TEXT)`,
  } : category === 'http' ? {
    gatewayHttpStatus: Prisma.sql`CAST("http_status_code" AS TEXT)`,
    method: Prisma.sql`"http_method_name"`,
    destinationCountry: Prisma.sql`"dst_country"`,
  } : {
    port: Prisma.sql`CAST("destination_port" AS TEXT)`,
    transport: Prisma.sql`"transport"`,
    detectedProtocol: Prisma.sql`"detected_protocol"`,
    destination: Prisma.sql`COALESCE(NULLIF(trim("sni"), ''), "destination_ip")`,
    destinationCountry: Prisma.sql`"dst_country"`,
  };
  const cte = Prisma.sql`WITH events AS NOT MATERIALIZED (
    SELECT * FROM ${table} WHERE "sourceAccountId" = ${accountId}
      AND "eventTimeMs" >= ${BigInt(range.start)} AND "eventTimeMs" < ${BigInt(range.end)}
      ${gatewayLogFilterSql(category, filters)}
  )`;
  const arrayDimensions = category === 'dns'
    ? [['application', 'query_application_ids'], ['category', 'query_category_ids'], ['matchedCategory', 'matchedCategoryIds']]
    : [['application', 'application_ids'], ['category', 'category_ids']];
  const scalarCounts = Object.entries(dimensions).map(([kind, value]) => Prisma.sql`
    SELECT ${kind} AS kind, ${value} AS value, COUNT(*) AS records FROM events GROUP BY value
  `);
  const arrayCounts = arrayDimensions.map(([kind, field]) => Prisma.sql`
    SELECT ${kind} AS kind, CAST(item.value AS TEXT) AS value, COUNT(DISTINCT events.id) AS records
    FROM events JOIN json_each(events.${Prisma.raw('"' + field + '"')}) AS item ON item.type = 'integer'
    GROUP BY value
  `);
  const [identity, groups, dns] = await Promise.all([
    prisma.$queryRaw<{ users: bigint; devices: bigint }[]>`${cte}
      SELECT COUNT(DISTINCT NULLIF(trim("user_id"), '')) AS users, COUNT(DISTINCT NULLIF(trim("device_id"), '')) AS devices FROM events
    `,
    prisma.$queryRaw<{ kind: string; value: string | null; records: bigint }[]>`${cte},
      groups AS (${Prisma.join([...scalarCounts, ...arrayCounts], ' UNION ALL ')}),
      top AS (SELECT *, row_number() OVER (PARTITION BY kind ORDER BY records DESC, value) AS position FROM groups)
      SELECT kind, value, records FROM top WHERE position <= 10 ORDER BY kind, position
    `,
    category === 'dns' ? prisma.$queryRaw<{ measuredLatency: bigint; meanLatencyMs: number | null; measuredCache: bigint; cacheHits: bigint }[]>`
      ${cte} SELECT COUNT("response_time_ms") AS "measuredLatency", AVG("response_time_ms") AS "meanLatencyMs",
        COUNT("is_response_cached") AS "measuredCache", COUNT(CASE WHEN "is_response_cached" = 1 THEN 1 END) AS "cacheHits"
      FROM events
    ` : null,
  ]);
  const health = dns?.[0];
  return {
    category, from: new Date(range.start).toISOString(), to: new Date(range.end).toISOString(),
    activeUsers: Number(identity[0].users), activeDevices: Number(identity[0].devices),
    dnsHealth: health ? { measuredLatency: Number(health.measuredLatency), averageLatencyMs: health.meanLatencyMs,
      measuredCache: Number(health.measuredCache), cacheHitRate: health.measuredCache
        ? Number(health.cacheHits) / Number(health.measuredCache) : null } : null,
    dimensions: [...Object.keys(dimensions), ...arrayDimensions.map(([kind]) => kind)].map(kind => ({
      kind, entries: groups.filter(row => row.kind === kind).map(row => ({ value: row.value, count: Number(row.records) })),
    })),
  };
}
