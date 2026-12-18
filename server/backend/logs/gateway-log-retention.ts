import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import { invalidateDnsRankingHours } from './gateway-dns-ranking-store';
import { dirtyAnalyticsDates, relatedSessionEnds, reportDate } from '../analytics/analytics-dirty';

const dayMs = 86_400_000;
const retentionDays = 365;
const pruneBatchSize = 1000;

export const gatewayLogTableNames = {
  dns: 'CloudflareDNSLog',
  network: 'CloudflareNetworkLog',
  http: 'CloudflareHTTPLog',
} as const;
export const networkSessionTable = 'CloudflareNetworkSession';

export function gatewayLogRetentionCutoff(now = new Date()) {
  return BigInt(now.getTime() - retentionDays * dayMs);
}

export async function pruneGatewayLogs(prisma: PrismaService, now = new Date()) {
  const cutoff = gatewayLogRetentionCutoff(now);
  let total = 0;
  for (const tableName of [...Object.values(gatewayLogTableNames), networkSessionTable]) {
    const table = Prisma.raw(`"${tableName}"`);
    let deleted: number;
    do {
      const deleteBatch = Prisma.sql`
        DELETE FROM ${table} WHERE "id" IN (
          SELECT "id" FROM ${table}
          WHERE "eventTimeMs" < ${cutoff}
          ORDER BY "eventTimeMs", "id"
          LIMIT ${pruneBatchSize}
        )
      `;
      deleted = await prisma.$transaction(async tx => {
        const rows = await tx.$queryRaw<{ sourceAccountId: string | null; eventTimeMs: bigint; sessionKey: string | null; sessionEndMs: bigint | null }[]>`
          ${deleteBatch} RETURNING "sourceAccountId", "eventTimeMs",
            ${tableName === gatewayLogTableNames.network || tableName === gatewayLogTableNames.http
              ? Prisma.sql`"session_id"` : tableName === networkSessionTable ? Prisma.sql`"sessionId"` : Prisma.sql`NULL`} AS "sessionKey",
            ${tableName === networkSessionTable ? Prisma.sql`"sessionEndMs"` : Prisma.sql`NULL`} AS "sessionEndMs"
        `;
        const accounts = new Map<string, { times: bigint[]; sessions: string[]; dnsTimes: bigint[] }>();
        for (const { sourceAccountId, eventTimeMs, sessionKey, sessionEndMs } of rows) {
          if (!sourceAccountId) continue;
          const item = accounts.get(sourceAccountId) ?? { times: [], sessions: [], dnsTimes: [] };
          item.times.push(sessionEndMs ?? eventTimeMs);
          if (sessionKey) item.sessions.push(sessionKey);
          if (tableName === gatewayLogTableNames.dns) item.dnsTimes.push(eventTimeMs);
          accounts.set(sourceAccountId, item);
        }
        for (const [accountId, item] of accounts) {
          if (item.dnsTimes.length) await invalidateDnsRankingHours(tx, accountId, item.dnsTimes);
          if (item.sessions.length) item.times.push(...await relatedSessionEnds(tx, accountId, item.sessions));
          await dirtyAnalyticsDates(tx, accountId, item.times);
        }
        return rows.length;
      });
      total += deleted;
    } while (deleted === pruneBatchSize);
  }
  await prisma.gatewayLogExplorerWindow.deleteMany({
    where: { endMs: { lt: cutoff }, status: { in: ['SUCCESS', 'GAP'] } },
  });
  const firstRetainedDate = reportDate(cutoff);
  await prisma.$transaction(async tx => {
    await tx.analyticsApplicationMapping.deleteMany({ where: { retiredAtMs: { not: null }, verifiedThroughMs: { lt: cutoff } } });
    const recentWindowDate = reportDate(BigInt(now.getTime() - 4 * dayMs));
    // A compatible old window stays available until a newer complete window is present.
    // Normal daily retention also removes all window rows outside retained history.
    await tx.$executeRaw`DELETE FROM "AnalyticsDailyDimension" WHERE "reportDate" < ${recentWindowDate}
      AND "kind" LIKE 'window:%' AND EXISTS (SELECT 1 FROM "GatewayLogExplorerWindow" w
        WHERE w."accountId" = "AnalyticsDailyDimension"."accountId" AND w."endMs" >= ${BigInt(now.getTime()-2*dayMs)}
          AND w."status"='SUCCESS' GROUP BY w."endMs" HAVING COUNT(DISTINCT w."category")=4)`;
    await tx.$executeRaw`DELETE FROM "AnalyticsDailyMeasurement" WHERE "reportDate" < ${recentWindowDate}
      AND "measure" LIKE 'window:%' AND EXISTS (SELECT 1 FROM "GatewayLogExplorerWindow" w
        WHERE w."accountId" = "AnalyticsDailyMeasurement"."accountId" AND w."endMs" >= ${BigInt(now.getTime()-2*dayMs)}
          AND w."status"='SUCCESS' GROUP BY w."endMs" HAVING COUNT(DISTINCT w."category")=4)`;
    await tx.analyticsObservation.deleteMany({ where: { endDate: { lt: firstRetainedDate } } });
    await tx.analyticsDailyMeasurement.deleteMany({ where: { reportDate: { lt: firstRetainedDate } } });
    await tx.analyticsDailyDimension.deleteMany({ where: { reportDate: { lt: firstRetainedDate } } });
    await tx.analyticsHourlyCore.deleteMany({ where: { reportDate: { lt: firstRetainedDate } } });
    await tx.analyticsDailyCore.deleteMany({ where: { reportDate: { lt: firstRetainedDate } } });
    await tx.analyticsPartition.deleteMany({ where: { reportDate: { lt: firstRetainedDate } } });
  });
  return total;
}
