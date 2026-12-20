import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import { reportBounds } from './analytics-dirty';
import { logWindowCoverage } from '../logs/log-explorer-coverage';
import { gatewayLogRetentionCutoff } from '../logs/gateway-log-retention';
import { createHash } from 'node:crypto';

const kinds = ['host', 'domain', 'policy', 'application', 'category', 'matchedCategory', 'attributedApplication', 'destination', 'route', 'tunnel', 'replica', 'egressRule', 'closeReason', 'tlsCertificateResult', 'onramp', 'country', 'privateAppAudience', 'service', 'port', 'transport', 'protocol', 'rcode', 'httpStatus'] as const;
type Kind = (typeof kinds)[number];
type CoreRow = { dataset: string; action: string; events: bigint; blocked: bigint; upload: bigint; download: bigint; uploadKnown: bigint; downloadKnown: bigint; lastObservedMs: bigint | null };
type RankRow = CoreRow & { dimensionKey: string };
type HourRow = { bucketMs: bigint; dataset: string; events: bigint; blocked: bigint; upload: bigint; download: bigint };
type DayRow = { bucketDate: string; dataset: string; events: bigint; blocked: bigint; upload: bigint; download: bigint };
type MeasurementRow = { dataset: string; measure: string; sampleCount: bigint; sampleSum: bigint; sampleMin: bigint | null; sampleMax: bigint | null };

export type AnalyticsQuery = { start?: string; end?: string; userId?: string; email?: string; deviceId?: string; kind?: string; dataset?: string; action?: string; limit?: string };

export async function queryBackgroundAnalytics(prisma: PrismaService, accountId: string, query: AnalyticsQuery) {
  const start = query.start;
  const end = query.end;
  if (!start || !end) throw new BadRequestException('Choose a start and end local date.');
  let from: bigint;
  let through: bigint;
  try {
    from = reportBounds(start).start;
    through = reportBounds(end).end;
  } catch {
    throw new BadRequestException('Choose valid local calendar dates.');
  }
  const retentionCutoff = gatewayLogRetentionCutoff();
  if (through <= from || through - from > 365n * 86_400_000n || through > BigInt(Date.now() + 86_400_000) || through <= retentionCutoff) {
    throw new BadRequestException('Choose up to 365 retained calendar days.');
  }
  const kind = query.kind ?? 'attributedApplication';
  if (!kinds.includes(kind as Kind)) throw new BadRequestException('Choose a supported analytics ranking.');
  const dataset = query.dataset ?? (['attributedApplication', 'destination', 'route', 'tunnel', 'replica', 'egressRule', 'closeReason', 'tlsCertificateResult', 'onramp', 'service'].includes(kind) ? 'sessions' : 'dns');
  if (!['dns', 'network', 'http', 'sessions'].includes(dataset)) throw new BadRequestException('Choose a supported dataset.');
  const selectedAction = query.action?.trim();
  if (selectedAction && !['Allow', 'Block', 'Bypass', 'Override', 'Safe Search', 'Authenticate', 'Audit SSH', 'Do not inspect', 'Isolate', 'Other', 'Unknown', 'Completed'].includes(selectedAction)) {
    throw new BadRequestException('Choose a supported action.');
  }
  const limit = query.limit === undefined ? 10 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new BadRequestException('Choose 1 to 100 ranking entries.');
  const user = query.userId?.trim().toLowerCase();
  const email = query.email?.trim().toLowerCase();
  const device = query.deviceId?.trim().toLowerCase();
  if (user && !/^[a-z0-9-]{1,128}$/.test(user)) throw new BadRequestException('Invalid user ID.');
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw new BadRequestException('Invalid email.');
  if (device && !/^[a-z0-9-]{1,128}$/.test(device)) throw new BadRequestException('Invalid device ID.');
  const userKey = user ? `cf-user:${user}` : null;
  const selectedEmailKey = email ? `email:${createHash('sha256').update(email).digest('hex')}` : null;
  const deviceKey = device ? `cf-device:${device}` : null;
  const filters = Prisma.sql`${userKey ? Prisma.sql`AND "userKey" = ${userKey}` : Prisma.empty}
    ${selectedEmailKey ? Prisma.sql`AND "emailKey" = ${selectedEmailKey}` : Prisma.empty}
    ${deviceKey ? Prisma.sql`AND "deviceKey" = ${deviceKey}` : Prisma.empty}`;
  const expectedDays = Number((through - from) / 86_400_000n);
  const [core, ranking, partitions, identity, measurements, series, explorerWindows, legacyWindows] = await prisma.$transaction(async (tx) =>
    Promise.all([
      tx.$queryRaw<CoreRow[]>`
      SELECT "dataset", "action", SUM("eventCount") AS events, SUM("blockedCount") AS blocked,
        SUM("uploadBytes") AS upload, SUM("downloadBytes") AS download,
        SUM("uploadKnown") AS uploadKnown, SUM("downloadKnown") AS downloadKnown,
        MAX("lastObservedMs") AS "lastObservedMs"
      FROM "AnalyticsDailyCore" WHERE "accountId" = ${accountId} AND "reportDate" >= ${start} AND "reportDate" <= ${end}
        ${filters} GROUP BY "dataset", "action" ORDER BY "dataset", "action"
    `,
      tx.$queryRaw<RankRow[]>`
      SELECT "dimensionKey", ${dataset} AS "dataset", 'All' AS "action", SUM("eventCount") AS events, SUM("blockedCount") AS blocked,
        SUM("uploadBytes") AS upload, SUM("downloadBytes") AS download,
        SUM("uploadKnown") AS uploadKnown, SUM("downloadKnown") AS downloadKnown,
        MAX("lastObservedMs") AS "lastObservedMs"
      FROM "AnalyticsDailyDimension" WHERE "accountId" = ${accountId} AND "reportDate" >= ${start} AND "reportDate" <= ${end}
        AND "kind" = ${kind} AND "dataset" = ${dataset} ${filters}
        ${
          kind === 'service'
            ? Prisma.sql`AND EXISTS (SELECT 1 FROM "AnalyticsPartition" p WHERE p."accountId"="AnalyticsDailyDimension"."accountId"
          AND p."reportDate"="AnalyticsDailyDimension"."reportDate" AND p."definitionVersion">=2)`
            : Prisma.empty
        }
        ${selectedAction ? Prisma.sql`AND "action" = ${selectedAction}` : Prisma.empty}
        GROUP BY "dimensionKey"
      ORDER BY (SUM("uploadBytes") + SUM("downloadBytes")) DESC, SUM("eventCount") DESC, "dimensionKey" ASC
      LIMIT ${limit}
    `,
      tx.analyticsPartition.findMany({ where: { accountId, reportDate: { gte: start, lte: end } }, select: { reportDate: true, sourceRevision: true, publishedRevision: true, status: true, publishedAt: true, excludedSessionRows: true }, orderBy: { reportDate: 'asc' } }),
      tx.$queryRaw<{ users: bigint; devices: bigint }[]>`
      SELECT COUNT(DISTINCT CASE WHEN "userKey" LIKE 'cf-user:%' THEN "userKey" END) AS users,
        COUNT(DISTINCT CASE WHEN "deviceKey" LIKE 'cf-device:%' THEN "deviceKey" END) AS devices
      FROM "AnalyticsDailyCore" WHERE "accountId" = ${accountId} AND "reportDate" >= ${start} AND "reportDate" <= ${end}
        ${filters}
    `,
      tx.$queryRaw<MeasurementRow[]>`
      SELECT "dataset", "measure", SUM("sampleCount") AS "sampleCount", SUM("sampleSum") AS "sampleSum",
        MIN("sampleMin") AS "sampleMin", MAX("sampleMax") AS "sampleMax"
      FROM "AnalyticsDailyMeasurement" WHERE "accountId" = ${accountId} AND "reportDate" >= ${start} AND "reportDate" <= ${end}
        AND "measure" NOT LIKE 'window:%' ${filters} GROUP BY "dataset", "measure" ORDER BY "dataset", "measure"
    `,
      expectedDays <= 31
        ? tx.$queryRaw<HourRow[]>`
      SELECT "hourStartMs" AS "bucketMs", "dataset", SUM("eventCount") AS events,
        SUM("blockedCount") AS blocked, SUM("uploadBytes") AS upload, SUM("downloadBytes") AS download
      FROM "AnalyticsHourlyCore" WHERE "accountId" = ${accountId} AND "reportDate" >= ${start} AND "reportDate" <= ${end}
        ${filters} GROUP BY "hourStartMs", "dataset" ORDER BY "hourStartMs", "dataset"
    `
        : tx.$queryRaw<DayRow[]>`
      SELECT "reportDate" AS "bucketDate", "dataset", SUM("eventCount") AS events,
        SUM("blockedCount") AS blocked, SUM("uploadBytes") AS upload, SUM("downloadBytes") AS download
      FROM "AnalyticsDailyCore" WHERE "accountId" = ${accountId} AND "reportDate" >= ${start} AND "reportDate" <= ${end}
        ${filters} GROUP BY "reportDate", "dataset" ORDER BY "reportDate", "dataset"
    `,
      tx.gatewayLogExplorerWindow.findMany({ where: { accountId, kind: { not: 'replay' }, status: { in: ['SUCCESS', 'GAP'] }, endMs: { gt: from }, availableFromMs: { lt: through } }, select: { category: true, availableFromMs: true, endMs: true } }),
      tx.gatewayLogImportWindow.findMany({ where: { accountId, status: 'SUCCESS', windowEnd: { gt: new Date(Number(from)) }, windowStart: { lt: new Date(Number(through)) } }, select: { category: true, windowStart: true, windowEnd: true } })
    ]), { maxWait: 10_000, timeout: 30_000 }
  );
  const published = partitions.filter((row) => row.status === 'published' && row.publishedRevision === row.sourceRevision);
  const sourceCoverage = Object.fromEntries(
    ['dns', 'network', 'http', 'sessions'].map((category) => {
      const windows = [
        ...explorerWindows
          .filter((row) => row.category === category)
          .map((row) => ({
            windowStart: new Date(Number(row.availableFromMs)),
            windowEnd: new Date(Number(row.endMs))
          })),
        ...legacyWindows
          .filter((row) => row.category === category)
          .map((row) => ({
            windowStart: row.windowStart,
            windowEnd: row.windowEnd
          }))
      ].sort((a, b) => a.windowStart.getTime() - b.windowStart.getTime());
      const coverage = logWindowCoverage(Number(from), Number(through), windows);
      return [category, coverage];
    })
  ) as Record<string, 'complete' | 'partial' | 'unknown'>;
  const status = partitions.length === 0 ? 'unavailable' : from >= retentionCutoff && published.length === expectedDays && published.every((row) => row.excludedSessionRows === 0n) && Object.values(sourceCoverage).every((value) => value === 'complete') ? 'published' : 'partial';
  const serialize = (row: CoreRow) => ({ dataset: row.dataset, action: row.action, events: row.events.toString(), blocked: row.blocked.toString(), uploadBytes: row.upload.toString(), downloadBytes: row.download.toString(), uploadKnown: row.uploadKnown.toString(), downloadKnown: row.downloadKnown.toString(), lastObservedAt: row.lastObservedMs === null ? null : new Date(Number(row.lastObservedMs)).toISOString() });
  return {
    from: new Date(Number(from)).toISOString(),
    to: new Date(Number(through)).toISOString(),
    timeZone: 'Asia/Kolkata',
    status,
    publishedDays: published.length,
    requestedDays: expectedDays,
    sourceCoverage,
    retentionTruncated: from < retentionCutoff,
    excludedSessionRows: partitions.reduce((total, row) => total + row.excludedSessionRows, 0n).toString(),
    latestPublishedAt: partitions.reduce<Date | null>((latest, row) => (row.publishedAt && (!latest || row.publishedAt > latest) ? row.publishedAt : latest), null)?.toISOString() ?? null,
    activeUsers: Number(identity[0]?.users ?? 0n),
    activeDevices: Number(identity[0]?.devices ?? 0n),
    totals: core.map(serialize),
    series: {
      granularity: expectedDays <= 31 ? 'hour' : 'day',
      entries: series.map((row) => ({
        bucket: 'bucketMs' in row ? new Date(Number(row.bucketMs)).toISOString() : row.bucketDate,
        dataset: row.dataset,
        events: row.events.toString(),
        blocked: row.blocked.toString(),
        uploadBytes: row.upload.toString(),
        downloadBytes: row.download.toString()
      }))
    },
    measurements: measurements.map((row) => ({ dataset: row.dataset, measure: row.measure, sampleCount: row.sampleCount.toString(), sampleSum: row.sampleSum.toString(), sampleMin: row.sampleMin?.toString() ?? null, sampleMax: row.sampleMax?.toString() ?? null })),
    ranking: { kind, entries: ranking.map((row) => ({ dimensionKey: row.dimensionKey, ...serialize(row) })) },
    filters: { userId: user ?? null, email: email ?? null, deviceId: device ?? null, dataset: dataset ?? null, action: selectedAction ?? null }
  };
}
