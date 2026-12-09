import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import {
  gatewayLogCategories, type GatewayLogAction, type GatewayLogAnalytics, type GatewayLogAnalyticsBucket,
  type GatewayLogAnalyticsPart, type GatewayLogCategory, type GatewayLogFilters, type GatewayLogRanking, type GatewayLogTotals, type GatewayLogView,
} from '../shared/types';
import { gatewayActionSql } from './gateway-log-actions';
import { readHttpInsights } from './gateway-log-activity';
import type { GatewayLogRange } from './gateway-log-range';
import { gatewayLogTableNames } from './gateway-log-retention';
import { gatewayLogFilterSql } from './gateway-log-filters';

const rankingLimit = 5;

function eventRange(accountId: string, range: GatewayLogRange) {
  return Prisma.sql`"sourceAccountId" = ${accountId}
    AND "eventTimeMs" >= ${BigInt(range.start)} AND "eventTimeMs" < ${BigInt(range.end)}`;
}

export async function readGatewayTotals(
  prisma: PrismaService, accountId: string, range: GatewayLogRange, filters: GatewayLogFilters,
): Promise<GatewayLogTotals> {
  const counts = gatewayLogCategories.map(category => Prisma.sql`
    SELECT ${category} AS "category", COUNT(*) AS "total",
      COUNT(CASE WHEN ${gatewayActionSql(category)} = 'Block' THEN 1 END) AS "blocked"
    FROM ${Prisma.raw(`"${gatewayLogTableNames[category]}"`)}
    WHERE ${eventRange(accountId, range)} ${gatewayLogFilterSql(category, filters)}
  `);
  const rows = await prisma.$queryRaw<{ category: GatewayLogCategory; total: bigint; blocked: bigint }[]>(Prisma.join(counts, ' UNION ALL '));
  return {
    from: new Date(range.start).toISOString(), to: new Date(range.end).toISOString(),
    categories: rows.map(({ category, total, blocked }) => ({ category, total: Number(total), blocked: Number(blocked) })),
  };
}

type ImportCoverage = { windowStart: Date; windowEnd: Date };

function coverage(from: number, to: number, windows: ImportCoverage[]): GatewayLogAnalyticsBucket['coverage'] {
  let through = from;
  let overlaps = false;
  for (const window of windows) {
    const start = window.windowStart.getTime();
    const end = window.windowEnd.getTime();
    if (start >= to) break;
    if (end <= through) continue;
    overlaps = true;
    if (start > through) return 'partial';
    through = end;
    if (through >= to) return 'complete';
  }
  return overlaps ? 'partial' : 'unknown';
}

async function trafficSeries(
  prisma: PrismaService, accountId: string, category: GatewayLogCategory, range: GatewayLogRange, filters?: GatewayLogFilters,
) {
  const table = Prisma.raw(`"${gatewayLogTableNames[category]}"`);
  const { floor, start, end, step } = range;
  const rows = await prisma.$queryRaw<{ bucket: bigint; action: GatewayLogAction; count: bigint }[]>`
    SELECT CAST(("eventTimeMs" - ${BigInt(floor)}) / ${BigInt(step)} AS INTEGER) AS "bucket",
      ${gatewayActionSql(category)} AS "action", COUNT(*) AS "count"
    FROM ${table}
    WHERE ${eventRange(accountId, range)} ${gatewayLogFilterSql(category, filters)}
    GROUP BY "bucket", "action"
  `;
  const windows = await prisma.gatewayLogImportWindow.findMany({
    where: { accountId, category, status: 'SUCCESS', windowStart: { lt: new Date(end) }, windowEnd: { gt: new Date(start) } },
    orderBy: { windowStart: 'asc' },
    select: { windowStart: true, windowEnd: true },
  });
  const buckets: GatewayLogAnalyticsBucket[] = [];
  for (let bucket = floor; bucket < end; bucket += step) {
    const from = Math.max(start, bucket);
    const to = Math.min(end, bucket + step);
    buckets.push({
      from: new Date(from).toISOString(), to: new Date(to).toISOString(),
      coverage: coverage(from, to, windows), actions: {},
    });
  }
  let total = 0;
  for (const { bucket, action, count } of rows) {
    const value = Number(count);
    total += value;
    buckets[Number(bucket)].actions[action] = value;
  }
  return { category, total, buckets };
}

const targetColumns = {
  dns: Prisma.sql`CASE WHEN trim("query") = '.' THEN '.' ELSE lower(rtrim(trim("query"), '.')) END`,
  network: Prisma.sql`lower(coalesce(nullif(trim("sni"), ''), trim("destination_ip")))`,
  http: Prisma.sql`lower(rtrim(trim("http_host"), '.'))`,
};

async function trafficRankings(
  prisma: PrismaService, accountId: string, category: GatewayLogCategory, range: GatewayLogRange, overview: boolean,
  filters?: GatewayLogFilters,
): Promise<GatewayLogRanking[]> {
  const table = Prisma.raw(`"${gatewayLogTableNames[category]}"`);
  const policy = category === 'dns' ? Prisma.sql`"policy_uuid"` : Prisma.sql`"rule_id"`;
  const validTarget = Prisma.sql`replace(replace(target, '[', ''), ']', '') NOT GLOB '*[^a-z0-9_.:-]*'`;
  const ranked = [
    { kind: 'target', field: Prisma.sql`target`, condition: validTarget },
    { kind: 'blockedTarget', field: Prisma.sql`target`, condition: Prisma.sql`decision = 'Block' AND ${validTarget}` },
    { kind: 'blockedUser', field: Prisma.sql`email`, condition: Prisma.sql`decision = 'Block'` },
    { kind: 'device', field: Prisma.sql`device`, condition: Prisma.sql`1 = 1` },
    { kind: 'country', field: Prisma.sql`country`, condition: Prisma.sql`1 = 1` },
    { kind: 'policy', field: Prisma.sql`policy`, condition: Prisma.sql`decision = 'Block'` },
  ] as const;
  const kinds = !overview || category === 'dns' ? ranked : ranked.filter(({ kind }) => kind === 'target');
  // Each aggregate can use the account/time index without retaining copies of all matching events.
  const groups = kinds.map(({ kind, field, condition }) => Prisma.sql`
    SELECT ${kind} AS "kind", ${field} AS "value", COUNT(*) AS "count"
    FROM events WHERE length(${field}) BETWEEN 1 AND 255 AND ${condition}
    GROUP BY ${field}
  `);
  const rows = await prisma.$queryRaw<{ kind: GatewayLogRanking['kind']; value: string; count: bigint }[]>`
    WITH events AS NOT MATERIALIZED (
      SELECT ${targetColumns[category]} AS target, ${gatewayActionSql(category)} AS decision,
        lower(trim("email")) AS email, lower(trim("device_id")) AS device,
        trim("src_country") AS country, lower(trim(${policy})) AS policy
      FROM ${table} WHERE ${eventRange(accountId, range)} ${gatewayLogFilterSql(category, filters)}
    ), groups AS (${Prisma.join(groups, ' UNION ALL ')}), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY "kind" ORDER BY "count" DESC, "value") AS "position" FROM groups
    )
    SELECT "kind", "value", "count" FROM ranked WHERE "position" <= ${rankingLimit} ORDER BY "kind", "position"
  `;
  return kinds.map(({ kind }) => ({
    category, kind,
    entries: rows.filter(row => row.kind === kind).map(row => ({ value: row.value, count: Number(row.count) })),
  }));
}

export async function readGatewayAnalytics(
  prisma: PrismaService, accountId: string, view: GatewayLogView, range: GatewayLogRange,
  filters?: GatewayLogFilters, part?: GatewayLogAnalyticsPart,
): Promise<GatewayLogAnalytics> {
  const overview = view === 'overview';
  const categories = overview ? gatewayLogCategories : [view];
  const from = new Date(range.start).toISOString();
  const to = new Date(range.end).toISOString();
  const series: GatewayLogAnalytics['series'] = [];
  const rankings: GatewayLogRanking[] = [];
  for (const category of categories) {
    if (part !== 'rankings') series.push(await trafficSeries(prisma, accountId, category, range, filters));
    if (part !== 'series') rankings.push(...await trafficRankings(prisma, accountId, category, range, overview, filters));
  }
  if (part !== 'series' && (overview || view === 'http')) {
    const http = await readHttpInsights(prisma, accountId, { from, to, startMs: range.start, endMs: range.end }, undefined, filters);
    rankings.push({
      category: 'http', kind: 'uniqueHttpHosts',
      entries: http.users.slice(0, rankingLimit).map(({ email, uniqueHosts }) => ({ value: email, count: uniqueHosts })),
    });
  }
  return { from, to, series, rankings };
}
