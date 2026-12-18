import type { PrismaService } from '../prisma.service';
import { queryBackgroundAnalytics } from './analytics-query';
import { reportDate } from './analytics-dirty';

const dayMs = 86_400_000;
function shift(date: string, days: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * dayMs).toISOString().slice(0, 10);
}
function totalBytes(rows: { dataset: string; events: string; uploadBytes: string; downloadBytes: string;
  uploadKnown: string; downloadKnown: string }[]) {
  let bytes = 0n;
  for (const row of rows.filter(item => item.dataset === 'sessions')) {
    if (row.uploadKnown !== row.events || row.downloadKnown !== row.events) return null;
    bytes += BigInt(row.uploadBytes) + BigInt(row.downloadBytes);
  }
  return bytes;
}
function totalBlocks(rows: { dataset: string; blocked: string }[]) {
  return rows.filter(row => row.dataset !== 'sessions').reduce((sum, row) => sum + BigInt(row.blocked), 0n);
}

export async function refreshAnalyticsObservations(prisma: PrismaService, accountId: string) {
  const today = reportDate(BigInt(Date.now()));
  const end = shift(today, -1);
  const currentStart = shift(end, -6);
  const previousEnd = shift(currentStart, -1);
  const previousStart = shift(previousEnd, -6);
  const [current, previous] = await Promise.all([
    queryBackgroundAnalytics(prisma, accountId, { start: currentStart, end }),
    queryBackgroundAnalytics(prisma, accountId, { start: previousStart, end: previousEnd }),
  ]);
  const completeDates = [current, previous].every(period =>
    period.publishedDays === 7 && !period.retentionTruncated);
  const completeBytes = completeDates && [current, previous].every(period =>
    period.sourceCoverage.sessions === 'complete' && BigInt(period.excludedSessionRows) === 0n);
  const completeBlocks = completeDates && [current, previous].every(period =>
    ['dns', 'network', 'http'].every(dataset => period.sourceCoverage[dataset] === 'complete'));
  const nowBytes = completeBytes ? totalBytes(current.totals) : null;
  const beforeBytes = completeBytes ? totalBytes(previous.totals) : null;
  const nowBlocks = completeBlocks ? totalBlocks(current.totals) : null;
  const beforeBlocks = completeBlocks ? totalBlocks(previous.totals) : null;
  const consumption = nowBytes !== null && beforeBytes !== null && beforeBytes > 0n &&
    nowBytes * 10n > beforeBytes * 13n;
  const repeatedBlocks = nowBlocks !== null && beforeBlocks !== null && nowBlocks >= 20n &&
    beforeBlocks > 0n && nowBlocks > beforeBlocks * 3n;
  const serviceRows = completeBytes ? await prisma.analyticsDailyDimension.groupBy({
    by: ['dimensionKey'],
    where: { accountId, reportDate: { gte: currentStart, lte: end }, dataset: 'sessions',
      kind: 'service', dimensionKey: { startsWith: 'app:' } },
    _sum: { uploadBytes: true, downloadBytes: true, eventCount: true,
      uploadKnown: true, downloadKnown: true },
  }) : [];
  const classified = serviceRows.map(row => ({ key: row.dimensionKey,
    bytes: (row._sum.uploadBytes ?? 0n) + (row._sum.downloadBytes ?? 0n),
    complete: row._sum.eventCount === row._sum.uploadKnown && row._sum.eventCount === row._sum.downloadKnown,
  })).filter(row => row.complete && row.bytes > 0n);
  classified.sort((a, b) => a.bytes === b.bytes ? a.key.localeCompare(b.key) : a.bytes > b.bytes ? -1 : 1);
  const topService = classified[0];
  const classifiedBytes = classified.reduce((sum, row) => sum + row.bytes, 0n);
  const topApp = topService ? await prisma.application.findUnique({ where: { id: topService.key.slice(4) },
    select: { name: true } }) : null;
  const serviceDetail = topService && classifiedBytes > 0n ?
    `${topApp?.name ?? topService.key.slice(4)} accounted for ${Number(topService.bytes * 1000n / classifiedBytes) / 10}% of confidently attributed local-service transfer during the last seven complete days.` : '';
  await prisma.$transaction(async tx => {
    for (const [ruleId, condition, title, detail, evidence] of [
      ['consumption-change-v1', consumption, 'Gateway transfer increased',
        'Measured completed-session transfer rose by more than 30% against the previous complete seven days.',
        { currentBytes: nowBytes?.toString(), previousBytes: beforeBytes?.toString() }],
      ['repeated-blocks-v1', repeatedBlocks, 'Gateway block decisions increased',
        'The three Gateway layers recorded at least 20 blocks and more than three times the prior complete seven days. These are decisions, not unique attempts.',
        { currentBlocks: nowBlocks?.toString(), previousBlocks: beforeBlocks?.toString() }],
      ['highest-service-v1', Boolean(topService), 'Most used configured service', serviceDetail,
        { serviceKey: topService?.key, serviceBytes: topService?.bytes.toString(),
          classifiedBytes: classifiedBytes.toString() }],
    ] as const) {
      const key = { accountId_ruleId_endDate: { accountId, ruleId, endDate: end } };
      if (condition) await tx.analyticsObservation.upsert({ where: key,
        create: { accountId, ruleId, endDate: end, severity: 'info', title, detail,
          evidence: JSON.stringify({ ...evidence, currentStart, end, previousStart, previousEnd }) },
        update: { title, detail, evidence: JSON.stringify({ ...evidence, currentStart, end, previousStart, previousEnd }),
          computedAt: new Date() } });
      else await tx.analyticsObservation.deleteMany({ where: { accountId, ruleId, endDate: end } });
    }
  });
}
