import { Prisma } from '@prisma/client';

const indiaOffsetMs = 330n * 60_000n;

export function reportDate(ms: bigint) {
  return new Date(Number(ms + indiaOffsetMs)).toISOString().slice(0, 10);
}

export function reportBounds(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid analytics report date.');
  }
  const start = BigInt(Date.parse(date + 'T00:00:00Z')) - indiaOffsetMs;
  return { start, end: start + 86_400_000n };
}

export async function dirtyAnalyticsDates(tx: Prisma.TransactionClient, accountId: string, times: bigint[]) {
  const dates = [...new Set(times.map(reportDate))];
  for (const date of dates) {
    await tx.$executeRaw`
      INSERT INTO "AnalyticsPartition" ("accountId", "reportDate", "sourceRevision", "status")
      VALUES (${accountId}, ${date}, 1, 'dirty')
      ON CONFLICT ("accountId", "reportDate") DO UPDATE SET
        "sourceRevision" = "AnalyticsPartition"."sourceRevision" + 1, "status" = 'dirty',
        "attempts" = 0, "nextRetryAt" = NULL
    `;
  }
}

export async function relatedSessionEnds(tx: Prisma.TransactionClient, accountId: string, sessionIds: string[]) {
  const ids = [...new Set(sessionIds.filter(Boolean))];
  if (!ids.length) return [];
  const ends: bigint[] = [];
  for (let offset = 0; offset < ids.length; offset += 500) {
    const rows = await tx.$queryRaw<{ sessionEndMs: bigint | null }[]>`
      SELECT "sessionEndMs" FROM "CloudflareNetworkSession"
      WHERE "sourceAccountId" = ${accountId} AND "sessionId" IN (${Prisma.join(ids.slice(offset, offset + 500))})
    `;
    for (const row of rows) if (row.sessionEndMs !== null) ends.push(row.sessionEndMs);
  }
  return ends;
}
