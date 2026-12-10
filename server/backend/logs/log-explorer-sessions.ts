import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import type { GatewaySessionAnalytics, GatewaySessionUsage } from '../shared/types';
import type { GatewayLogRange } from './gateway-log-range';
import { gatewayLogRetentionCutoff } from './gateway-log-retention';
import { logWindowCoverage, readExplorerCoverage } from './log-explorer-coverage';
import { warpOrigin } from '../applications/application-private-routing';

const radix = 4_294_967_296n;
const failedCloseReasons = [
  'CLIENT_TLS_ERROR', 'CLIENT_ERROR', 'ORIGIN_TLS_ERROR', 'ORIGIN_ERROR', 'ORIGIN_UNREACHABLE', 'ORIGIN_UNROUTABLE',
  'PROXY_CONN_REFUSED', 'EGRESS_PORT_ALLOCATION_ERROR', 'MISMATCHED_IP_VERSIONS', 'TOO_MANY_ACTIVE_SESSIONS_FOR_ACCOUNT',
  'TOO_MANY_ACTIVE_SESSIONS_FOR_USER', 'TOO_MANY_NEW_SESSIONS_FOR_ACCOUNT', 'TOO_MANY_NEW_SESSIONS_FOR_USER',
];

type Bytes = { uploadHigh: bigint | null; uploadLow: bigint | null; downloadHigh: bigint | null; downloadLow: bigint | null };
type Summary = Bytes & { valid: bigint; ambiguous: bigint; uploads: bigint; downloads: bigint; users: bigint; devices: bigint };
const amount = (high: bigint | null, low: bigint | null) => high === null || low === null ? null : high * radix + low;

const sums = Prisma.sql`
  SUM("bytesSent" / ${radix}) AS "uploadHigh", SUM("bytesSent" % ${radix}) AS "uploadLow",
  SUM("bytesReceived" / ${radix}) AS "downloadHigh", SUM("bytesReceived" % ${radix}) AS "downloadLow"
`;

function sessionFacts(accountId: string, range: GatewayLogRange) {
  return Prisma.sql`WITH scoped AS MATERIALIZED (
    SELECT s.*, CASE WHEN NULLIF(trim(s."sessionId"), '') IS NULL OR EXISTS (
      SELECT 1 FROM "CloudflareNetworkSession" AS other
      WHERE other."sourceAccountId" = s."sourceAccountId" AND other."sessionId" = s."sessionId"
        AND other."id" <> s."id" AND other."eventTimeMs" >= ${gatewayLogRetentionCutoff()}
    ) THEN 1 ELSE 0 END AS ambiguous
    FROM "CloudflareNetworkSession" AS s
    WHERE s."sourceAccountId" = ${accountId} AND s."sessionEndMs" >= ${BigInt(range.start)} AND s."sessionEndMs" < ${BigInt(range.end)}
  ), facts AS (SELECT * FROM scoped WHERE ambiguous = 0)`;
}

function sessionCover(coverage: GatewaySessionUsage['coverage'], ambiguous: bigint, valid: bigint) {
  return coverage === 'complete' && ambiguous ? 'partial'
    : coverage === 'unknown' && (valid || ambiguous) ? 'partial' : coverage;
}

export async function readSessionUsage(prisma: PrismaService, accountId: string, range: GatewayLogRange): Promise<GatewaySessionUsage> {
  const { summary } = await readSummary(prisma, accountId, range);
  return summary;
}

async function readSummary(prisma: PrismaService, accountId: string, range: GatewayLogRange) {
  const cte = sessionFacts(accountId, range);
  const [rows, windows] = await Promise.all([
    prisma.$queryRaw<Summary[]>`${cte}
      SELECT COUNT(*) AS valid, COUNT("bytesSent") AS uploads, COUNT("bytesReceived") AS downloads,
        COUNT(DISTINCT NULLIF(trim("userId"), '')) AS users, COUNT(DISTINCT NULLIF(trim("deviceId"), '')) AS devices,
        (SELECT COUNT(DISTINCT COALESCE(NULLIF(trim("sessionId"), ''), "id")) FROM scoped WHERE ambiguous) AS ambiguous,
        ${sums}
      FROM facts
    `,
    readExplorerCoverage(prisma, accountId, 'sessions', range.start, range.end),
  ]);
  const row = rows[0];
  const coverage = sessionCover(logWindowCoverage(range.start, range.end, windows), row.ambiguous, row.valid);
  const verifiedEmpty = coverage === 'complete' && !row.valid;
  const upload = verifiedEmpty ? 0n : amount(row.uploadHigh, row.uploadLow);
  const download = verifiedEmpty ? 0n : amount(row.downloadHigh, row.downloadLow);
  const summary = {
    from: new Date(range.start).toISOString(), to: new Date(range.end).toISOString(), coverage,
    completedSessions: row.valid || coverage === 'complete' ? Number(row.valid) : null,
    ambiguousSessions: Number(row.ambiguous),
    uploadBytes: upload?.toString() ?? null, downloadBytes: download?.toString() ?? null,
    totalBytes: upload !== null && download !== null && row.uploads === row.valid && row.downloads === row.valid
      ? (upload + download).toString() : null,
    measuredUploadSessions: Number(row.uploads), measuredDownloadSessions: Number(row.downloads),
  };
  return { summary, activeUsers: Number(row.users), activeDevices: Number(row.devices) };
}

const dimensions = {
  user: Prisma.sql`NULLIF(trim("userId"), '')`,
  device: Prisma.sql`NULLIF(trim("deviceId"), '')`,
  destination: Prisma.sql`CASE WHEN NULLIF(trim("resolvedFqdn"), '') IS NOT NULL THEN 'Resolved FQDN · ' || "resolvedFqdn"
    WHEN NULLIF(trim("sni"), '') IS NOT NULL THEN 'SNI · ' || "sni"
    WHEN NULLIF(trim("originIp"), '') IS NOT NULL THEN 'Origin IP · ' || "originIp" END`,
  routing: Prisma.sql`NULLIF(trim("offramp"), '')`,
  tunnel: Prisma.sql`NULLIF(trim("destinationTunnelId"), '')`,
  replica: Prisma.sql`NULLIF(trim("destinationReplicaId"), '')`,
  egressRule: Prisma.sql`COALESCE(NULLIF(trim("egressRuleName"), ''), NULLIF(trim("egressRuleId"), ''))`,
  protocol: Prisma.sql`COALESCE(NULLIF(trim("detectedProtocol"), ''), NULLIF(trim("protocol"), ''))`,
  tcpCloseReason: Prisma.sql`CASE WHEN upper(trim("protocol")) = 'TCP' THEN CASE
      WHEN upper(trim("connectionCloseReason")) IN (${Prisma.join(failedCloseReasons)}) THEN 'Failure · ' || "connectionCloseReason"
      ELSE NULLIF(trim("connectionCloseReason"), '') END ELSE 'Non-TCP' END`,
};

type Rank = Bytes & { value: string | null; dimension: string; sessions: bigint };

async function privateOrigins(prisma: PrismaService) {
  const apps = await prisma.application.findMany({
    where: { exposureType: 'WARP', tunnelId: { not: null } },
    select: { name: true, destinationUrl: true, tunnelId: true },
  });
  return apps.flatMap(app => {
    try {
      const origin = warpOrigin(app.destinationUrl, true);
      return app.tunnelId ? [{ ...origin, name: app.name, tunnelId: app.tunnelId, port: Number(origin.port) }] : [];
    } catch {
      return [];
    }
  });
}

export async function readSessionAnalytics(prisma: PrismaService, accountId: string, range: GatewayLogRange): Promise<GatewaySessionAnalytics> {
  const cte = sessionFacts(accountId, range);
  const origins = JSON.stringify(await privateOrigins(prisma));
  const rankSql = Object.entries(dimensions).map(([dimension, value]) => Prisma.sql`
    SELECT ${dimension} AS dimension, ${value} AS value, COUNT(*) AS sessions, ${sums} FROM facts GROUP BY value
  `);
  const candidates = ['CloudflareNetworkLog', 'CloudflareHTTPLog'].map(name => Prisma.sql`
    SELECT facts."id" AS fact, CAST(app.value AS INTEGER) AS appId
    FROM facts JOIN ${Prisma.raw('"' + name + '"')} AS event
      ON event."sourceAccountId" = ${accountId} AND event."session_id" = facts."sessionId"
      AND event.logSource = 'log_explorer' AND event.session_id IS NOT NULL
    JOIN json_each(event."application_ids") AS app ON app.type = 'integer'
  `);
  const timings = {
    duration: Prisma.sql`"durationMs"`,
    clientTCPHandshake: Prisma.sql`CASE WHEN upper(trim("protocol")) = 'TCP' THEN "clientTcpHandshakeMs" END`,
    clientTLSHandshake: Prisma.sql`"clientTlsHandshakeMs"`,
    originTLSHandshake: Prisma.sql`"originTlsHandshakeMs"`,
    ruleEvaluation: Prisma.sql`"ruleEvaluationMs"`,
  };
  const [summary, ranks, measured, series] = await Promise.all([
    readSummary(prisma, accountId, range),
    prisma.$queryRaw<Rank[]>`${cte}, candidates AS (${Prisma.join(candidates, ' UNION ')}),
      classified AS (
        SELECT fact, CASE WHEN COUNT(*) = 1 THEN CAST(MIN(appId) AS TEXT) ELSE 'Ambiguous' END AS label
        FROM candidates GROUP BY fact
      ), privateService AS (
        SELECT facts."id" AS fact, CASE WHEN COUNT(*) = 1 THEN MIN(json_extract(route.value, '$.name')) ELSE 'Ambiguous' END AS name
        FROM facts JOIN json_each(${origins}) AS route
          ON facts."offramp" = 'CFD_TUNNEL' AND facts."destinationTunnelId" = json_extract(route.value, '$.tunnelId')
          AND facts."originPort" = json_extract(route.value, '$.port')
          AND (lower(facts."originIp") = json_extract(route.value, '$.host')
            OR (json_extract(route.value, '$.cidr') IS NULL
              AND (lower(rtrim(facts."resolvedFqdn", '.')) = json_extract(route.value, '$.host')
                OR lower(rtrim(facts."sni", '.')) = json_extract(route.value, '$.host'))))
        GROUP BY facts."id"
      ), groups AS (
        ${Prisma.join(rankSql, ' UNION ALL ')}
        UNION ALL SELECT 'application', classified.label, COUNT(*), ${sums}
          FROM facts LEFT JOIN classified ON classified.fact = facts."id" GROUP BY classified.label
        UNION ALL SELECT 'privateService', privateService.name, COUNT(*), ${sums}
          FROM facts LEFT JOIN privateService ON privateService.fact = facts."id"
          WHERE facts."offramp" = 'CFD_TUNNEL' GROUP BY privateService.name
      ), ordered AS (
        SELECT *, row_number() OVER (PARTITION BY dimension ORDER BY
          COALESCE("uploadHigh", 0) + COALESCE("downloadHigh", 0)
          + (COALESCE("uploadLow", 0) + COALESCE("downloadLow", 0)) / ${radix} DESC,
          (COALESCE("uploadLow", 0) + COALESCE("downloadLow", 0)) % ${radix} DESC,
          sessions DESC, value) AS position FROM groups
      ) SELECT * FROM ordered WHERE position <= 10 ORDER BY dimension, position`,
    prisma.$queryRaw<{ metric: string; measured: bigint; averageMs: number | null }[]>`${cte}
      ${Prisma.join(Object.entries(timings).map(([name, expression]) => Prisma.sql`
        SELECT ${name} AS metric, COUNT(${expression}) AS measured, AVG(${expression}) AS averageMs FROM facts
      `), ' UNION ALL ')}
    `,
    prisma.$queryRaw<(Bytes & { bucket: bigint; sessions: bigint })[]>`${cte}
      SELECT ("sessionEndMs" - ${BigInt(range.floor)}) / ${BigInt(range.step)} AS bucket,
        COUNT(*) AS sessions, ${sums} FROM facts GROUP BY bucket ORDER BY bucket
    `,
  ]);
  return {
    ...summary.summary, activeUsers: summary.activeUsers, activeDevices: summary.activeDevices,
    rankings: [...Object.keys(dimensions), 'application', 'privateService'].map(dimension => ({
      dimension, entries: ranks.filter(rank => rank.dimension === dimension).map(row => ({
        value: row.value, sessions: Number(row.sessions),
        uploadBytes: amount(row.uploadHigh, row.uploadLow)?.toString() ?? null,
        downloadBytes: amount(row.downloadHigh, row.downloadLow)?.toString() ?? null,
      })),
    })),
    timings: measured.map(row => ({ ...row, measured: Number(row.measured) })),
    series: series.map(row => {
      const bucket = range.floor + Number(row.bucket) * range.step;
      return {
        from: new Date(Math.max(bucket, range.start)).toISOString(), to: new Date(Math.min(bucket + range.step, range.end)).toISOString(),
        sessions: Number(row.sessions), uploadBytes: amount(row.uploadHigh, row.uploadLow)?.toString() ?? null,
        downloadBytes: amount(row.downloadHigh, row.downloadLow)?.toString() ?? null,
      };
    }),
  };
}
