import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { PrismaService } from '../prisma.service';
import { gatewayLogRetentionCutoff } from '../logs/gateway-log-retention';
import { logWindowCoverage } from '../logs/log-explorer-coverage';
import { reportBounds, reportDate } from './analytics-dirty';
import { queryBackgroundAnalytics, type AnalyticsQuery } from './analytics-query';
import { analyticsWorkerRuntime } from './analytics-worker-runtime';

type Count = { events: bigint; blocked: bigint; upload: bigint; download: bigint;
  uploadKnown: bigint; downloadKnown: bigint; last: bigint | null };
type CountRow = { key: string[]; sum: Count };
type MeasureRow = { key: string[]; count: bigint; sum: bigint; min: bigint; max: bigint };
type Preview = { status: 'preview'; excludedSessions: bigint; core: CountRow[]; hourly: CountRow[];
  dimension: CountRow[]; measurements: MeasureRow[] };

function exactTimestamp(value: string | undefined) {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    throw new BadRequestException('Choose exact startAt and endAt timestamps with time zones.');
  }
  const at = Date.parse(value);
  if (!Number.isFinite(at)) throw new BadRequestException('Choose valid exact timestamps.');
  return BigInt(at);
}

function previewInterval(prisma: PrismaService, accountId: string, from: bigint, through: bigint,
  options: { kind: string; dataset: string; action?: string; userKey?: string; deviceKey?: string; emailKey?: string }) {
  return new Promise<Preview>((resolve, reject) => {
    const runtime = analyticsWorkerRuntime();
    const worker = new Worker(runtime.path, { execArgv: runtime.execArgv, workerData: {
      databasePath: prisma.databasePath, accountId, date: reportDate(from), token: '',
      preview: { start: from, end: through, ...options },
    } });
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; void worker.terminate();
      reject(new ServiceUnavailableException('The exact analytics query exceeded its processing limit. Choose a shorter range.')); } }, 120_000);
    timer.unref();
    worker.once('message', (result: Preview | { status: 'failed'; error: string }) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (result.status === 'preview') resolve(result);
      else reject(new ServiceUnavailableException(result.error));
    });
    worker.once('error', error => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } });
    worker.once('exit', code => { if (!settled) { settled = true; clearTimeout(timer);
      reject(new Error(`Exact analytics worker exited with code ${code}.`)); } });
  });
}

function merge(rows: CountRow[], key: (row: CountRow) => string) {
  const groups = new Map<string, { row: CountRow; sum: Count }>();
  for (const row of rows) {
    const id = key(row);
    let group = groups.get(id);
    if (!group) { group = { row, sum: { events: 0n, blocked: 0n, upload: 0n, download: 0n,
      uploadKnown: 0n, downloadKnown: 0n, last: null } }; groups.set(id, group); }
    group.sum.events += row.sum.events;
    group.sum.blocked += row.sum.blocked;
    group.sum.upload += row.sum.upload;
    group.sum.download += row.sum.download;
    group.sum.uploadKnown += row.sum.uploadKnown;
    group.sum.downloadKnown += row.sum.downloadKnown;
    if (row.sum.last !== null && (group.sum.last === null || row.sum.last > group.sum.last)) group.sum.last = row.sum.last;
  }
  return [...groups.values()];
}

function serialized(sum: Count) {
  return { events: sum.events.toString(), blocked: sum.blocked.toString(),
    uploadBytes: sum.upload.toString(), downloadBytes: sum.download.toString(),
    uploadKnown: sum.uploadKnown.toString(), downloadKnown: sum.downloadKnown.toString(),
    lastObservedAt: sum.last === null ? null : new Date(Number(sum.last)).toISOString() };
}

export async function queryExactBackgroundAnalytics(prisma: PrismaService, accountId: string,
  query: AnalyticsQuery & { startAt?: string; endAt?: string }) {
  const from = exactTimestamp(query.startAt);
  const through = exactTimestamp(query.endAt);
  if (through <= from || through - from > 365n * 86_400_000n || through > BigInt(Date.now()) ||
    from < gatewayLogRetentionCutoff()) {
    throw new BadRequestException('Choose an exact range within retained history, ending no later than now and spanning at most 365 days.');
  }
  // A single retained day validates the shared ranking and identity filters without rounding
  // a 365-day exact interval into as many as 366 local dates.
  const validated = await queryBackgroundAnalytics(prisma, accountId, {
    ...query, start: reportDate(from), end: reportDate(from),
  });
  const firstDay = reportBounds(reportDate(from));
  const lastDay = reportBounds(reportDate(through - 1n));
  const boundaryIntervals: { start: bigint; end: bigint }[] = [];
  if (from > firstDay.start) boundaryIntervals.push({ start: from, end: through < firstDay.end ? through : firstDay.end });
  if (through < lastDay.end && (!boundaryIntervals.length || lastDay.start >= firstDay.end)) {
    boundaryIntervals.push({ start: lastDay.start, end: through });
  }
  if (!boundaryIntervals.length) return { ...await queryBackgroundAnalytics(prisma, accountId, {
    ...query, start: reportDate(from), end: reportDate(through - 1n),
  }), exactRange: true };
  const partitionWhere = { accountId, reportDate: { gte: reportDate(from), lte: reportDate(through - 1n) } };
  const revisionsBefore = await prisma.analyticsPartition.findMany({ where: partitionWhere,
    select: { reportDate: true, sourceRevision: true }, orderBy: { reportDate: 'asc' } });
  const interiorFrom = from > firstDay.start ? firstDay.end : from;
  const interiorThrough = through < lastDay.end ? lastDay.start : through;
  const interior = interiorThrough > interiorFrom ? await queryBackgroundAnalytics(prisma, accountId, {
    ...query, start: reportDate(interiorFrom), end: reportDate(interiorThrough - 1n),
  }) : null;
  const options = {
    kind: validated.ranking.kind, dataset: validated.filters.dataset!,
    action: validated.filters.action ?? undefined,
    userKey: validated.filters.userId ? `cf-user:${validated.filters.userId}` : undefined,
    deviceKey: validated.filters.deviceId ? `cf-device:${validated.filters.deviceId}` : undefined,
    emailKey: validated.filters.email ? `email:${createHash('sha256').update(validated.filters.email).digest('hex')}` : undefined,
  };
  const previews: Preview[] = [];
  for (const interval of boundaryIntervals) {
    previews.push(await previewInterval(prisma, accountId, interval.start, interval.end, options));
  }
  const preview = { core: previews.flatMap(row => row.core), hourly: previews.flatMap(row => row.hourly),
    dimension: previews.flatMap(row => row.dimension), measurements: previews.flatMap(row => row.measurements),
    excludedSessions: previews.reduce((total, row) => total + row.excludedSessions, 0n) };
  const [explorer, legacy] = await Promise.all([
    prisma.gatewayLogExplorerWindow.findMany({ where: { accountId, kind: { not: 'replay' },
      status: { in: ['SUCCESS', 'GAP'] }, endMs: { gt: from }, availableFromMs: { lt: through } },
    select: { category: true, availableFromMs: true, endMs: true } }),
    prisma.gatewayLogImportWindow.findMany({ where: { accountId, status: 'SUCCESS',
      windowEnd: { gt: new Date(Number(from)) }, windowStart: { lt: new Date(Number(through)) } },
    select: { category: true, windowStart: true, windowEnd: true } }),
  ]);
  const sourceCoverage = Object.fromEntries(['dns', 'network', 'http', 'sessions'].map(category => [category,
    logWindowCoverage(Number(from), Number(through), [
      ...explorer.filter(row => row.category === category).map(row => ({
        windowStart: new Date(Number(row.availableFromMs)), windowEnd: new Date(Number(row.endMs)),
      })),
      ...legacy.filter(row => row.category === category).map(row => ({ windowStart: row.windowStart, windowEnd: row.windowEnd })),
    ].sort((a, b) => a.windowStart.getTime() - b.windowStart.getTime()))])) as Record<string, 'complete' | 'partial' | 'unknown'>;
  const ranks = new Map<string, Count>();
  for (const row of interior?.ranking.entries ?? []) ranks.set(row.dimensionKey, {
    events: BigInt(row.events), blocked: BigInt(row.blocked), upload: BigInt(row.uploadBytes),
    download: BigInt(row.downloadBytes), uploadKnown: BigInt(row.uploadKnown),
    downloadKnown: BigInt(row.downloadKnown), last: row.lastObservedAt ? BigInt(Date.parse(row.lastObservedAt)) : null,
  });
  const boundaryKeys = [...new Set(preview.dimension.map(row => row.key[4]))];
  if (interior && boundaryKeys.length) {
    const verifiedServiceDates=options.kind==='service'?await prisma.analyticsPartition.findMany({where:{accountId,definitionVersion:{gte:2},reportDate:{gte:reportDate(interiorFrom),lte:reportDate(interiorThrough-1n)}},select:{reportDate:true}}):null;
    for (let index = 0; index < boundaryKeys.length; index += 400) {
      const rows = await prisma.analyticsDailyDimension.groupBy({
        by: ['dimensionKey'], where: { accountId, reportDate: { gte: reportDate(interiorFrom),
          lte: reportDate(interiorThrough - 1n), ...(verifiedServiceDates?{in:verifiedServiceDates.map(row=>row.reportDate)}:{}) }, kind: options.kind, dataset: options.dataset,
          dimensionKey: { in: boundaryKeys.slice(index, index + 400) }, userKey: options.userKey,
          deviceKey: options.deviceKey, emailKey: options.emailKey, action: options.action },
        _sum: { eventCount: true, blockedCount: true, uploadBytes: true, downloadBytes: true,
          uploadKnown: true, downloadKnown: true }, _max: { lastObservedMs: true },
      });
      for (const row of rows) ranks.set(row.dimensionKey, {
        events: row._sum.eventCount ?? 0n, blocked: row._sum.blockedCount ?? 0n,
        upload: row._sum.uploadBytes ?? 0n, download: row._sum.downloadBytes ?? 0n,
        uploadKnown: row._sum.uploadKnown ?? 0n, downloadKnown: row._sum.downloadKnown ?? 0n,
        last: row._max.lastObservedMs,
      });
    }
  }
  for (const { row, sum } of merge(preview.dimension, item => item.key[4])) {
    const key = row.key[4];
    const found = ranks.get(key);
    if (found) {
      found.events += sum.events; found.blocked += sum.blocked; found.upload += sum.upload;
      found.download += sum.download; found.uploadKnown += sum.uploadKnown;
      found.downloadKnown += sum.downloadKnown;
      if (sum.last !== null && (found.last === null || found.last < sum.last)) found.last = sum.last;
    } else ranks.set(key, { ...sum });
  }
  const ranking = [...ranks].sort(([aKey, a], [bKey, b]) => {
    const aBytes = a.upload + a.download;
    const bBytes = b.upload + b.download;
    return aBytes === bBytes ? a.events === b.events ? aKey.localeCompare(bKey) :
      a.events > b.events ? -1 : 1 : aBytes > bBytes ? -1 : 1;
  }).slice(0, Number(query.limit ?? 10));
  const measures = new Map<string, { dataset: string; measure: string; count: bigint; sum: bigint; min: bigint; max: bigint }>();
  for (const row of interior?.measurements ?? []) {
    if (row.sampleMin === null || row.sampleMax === null) continue;
    measures.set(`${row.dataset}:${row.measure}`, { dataset: row.dataset, measure: row.measure,
      count: BigInt(row.sampleCount), sum: BigInt(row.sampleSum), min: BigInt(row.sampleMin), max: BigInt(row.sampleMax) });
  }
  for (const row of preview.measurements) {
    const id = `${row.key[2]}:${row.key[3]}`;
    const item = measures.get(id);
    if (item) { item.count += row.count; item.sum += row.sum; if (item.min > row.min) item.min = row.min;
      if (item.max < row.max) item.max = row.max; }
    else measures.set(id, { dataset: row.key[2], measure: row.key[3], count: row.count, sum: row.sum,
      min: row.min, max: row.max });
  }
  const interiorTotals: CountRow[] = (interior?.totals ?? []).map(row => ({
    key: [accountId, '', row.dataset, '', '', '', row.action],
    sum: { events: BigInt(row.events), blocked: BigInt(row.blocked), upload: BigInt(row.uploadBytes),
      download: BigInt(row.downloadBytes), uploadKnown: BigInt(row.uploadKnown),
      downloadKnown: BigInt(row.downloadKnown), last: row.lastObservedAt ? BigInt(Date.parse(row.lastObservedAt)) : null },
  }));
  const granularity = through - from <= 31n * 86_400_000n ? 'hour' as const : 'day' as const;
  const series = new Map<string, { bucket: string; dataset: string; events: bigint; blocked: bigint;
    upload: bigint; download: bigint }>();
  const addSeries = (bucket: string, dataset: string, events: bigint, blocked: bigint, upload: bigint, download: bigint) => {
    const id = `${bucket}:${dataset}`;
    const found = series.get(id);
    if (found) { found.events += events; found.blocked += blocked; found.upload += upload; found.download += download; }
    else series.set(id, { bucket, dataset, events, blocked, upload, download });
  };
  for (const row of interior?.series.entries ?? []) {
    const bucket = granularity === 'day' && interior?.series.granularity === 'hour' ?
      reportDate(BigInt(Date.parse(row.bucket))) : row.bucket;
    addSeries(bucket, row.dataset, BigInt(row.events), BigInt(row.blocked),
      BigInt(row.uploadBytes), BigInt(row.downloadBytes));
  }
  for (const row of preview.hourly) {
    const bucket = granularity === 'day' ? reportDate(BigInt(row.key[2])) :
      new Date(Number(BigInt(row.key[2]))).toISOString();
    addSeries(bucket, row.key[3], row.sum.events, row.sum.blocked, row.sum.upload, row.sum.download);
  }
  const identityRows = interior ? await prisma.$queryRaw<{ userKey: string; deviceKey: string }[]>`
    SELECT DISTINCT "userKey", "deviceKey" FROM "AnalyticsDailyCore"
    WHERE "accountId" = ${accountId} AND "reportDate" >= ${reportDate(interiorFrom)}
      AND "reportDate" <= ${reportDate(interiorThrough - 1n)}
      ${options.userKey ? Prisma.sql`AND "userKey" = ${options.userKey}` : Prisma.empty}
      ${options.deviceKey ? Prisma.sql`AND "deviceKey" = ${options.deviceKey}` : Prisma.empty}
      ${options.emailKey ? Prisma.sql`AND "emailKey" = ${options.emailKey}` : Prisma.empty}
  ` : [];
  const users = new Set([...identityRows.map(row => row.userKey), ...preview.core.map(row => row.key[3])]
    .filter(key => key.startsWith('cf-user:')));
  const devices = new Set([...identityRows.map(row => row.deviceKey), ...preview.core.map(row => row.key[4])]
    .filter(key => key.startsWith('cf-device:')));
  const excludedSessions = preview.excludedSessions + BigInt(interior?.excludedSessionRows ?? '0');
  const revisionsAfter = await prisma.analyticsPartition.findMany({ where: partitionWhere,
    select: { reportDate: true, sourceRevision: true }, orderBy: { reportDate: 'asc' } });
  const sourceChangedDuringQuery = revisionsBefore.length !== revisionsAfter.length ||
    revisionsBefore.some((row, index) => row.reportDate !== revisionsAfter[index].reportDate ||
      row.sourceRevision !== revisionsAfter[index].sourceRevision);
  return { ...validated, exactRange: true, from: new Date(Number(from)).toISOString(),
    to: new Date(Number(through)).toISOString(),
    status: !sourceChangedDuringQuery && (!interior || interior.status === 'published') &&
      Object.values(sourceCoverage).every(value => value === 'complete') && excludedSessions === 0n ?
      'published' as const : 'partial' as const,
    publishedDays: interior?.publishedDays ?? 0, requestedDays: interior?.requestedDays ?? 0,
    sourceCoverage, retentionTruncated: false, sourceChangedDuringQuery,
    excludedSessionRows: excludedSessions.toString(), latestPublishedAt: interior?.latestPublishedAt ?? null,
    activeUsers: users.size, activeDevices: devices.size,
    totals: merge([...interiorTotals, ...preview.core], row => `${row.key[2]}:${row.key[6]}`).map(({ row, sum }) => ({
      dataset: row.key[2], action: row.key[6], ...serialized(sum),
    })),
    series: { granularity, entries: [...series.values()].sort((a, b) => a.bucket.localeCompare(b.bucket) ||
      a.dataset.localeCompare(b.dataset)).map(row => ({ bucket: row.bucket, dataset: row.dataset,
      events: row.events.toString(), blocked: row.blocked.toString(), uploadBytes: row.upload.toString(),
      downloadBytes: row.download.toString() })) },
    measurements: [...measures.values()].map(row => ({ dataset: row.dataset, measure: row.measure,
      sampleCount: row.count.toString(), sampleSum: row.sum.toString(),
      sampleMin: row.min.toString(), sampleMax: row.max.toString() })),
    ranking: { kind: validated.ranking.kind, entries: ranking.map(([dimensionKey, sum]) => ({
      dimensionKey, dataset: options.dataset, action: 'All', ...serialized(sum),
    })) },
  };
}
