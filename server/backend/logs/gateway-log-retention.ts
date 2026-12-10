import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import { invalidateDnsRankingHours } from './gateway-dns-ranking-store';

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
      deleted = tableName === gatewayLogTableNames.dns ? await prisma.$transaction(async tx => {
        const rows = await tx.$queryRaw<{ sourceAccountId: string | null; eventTimeMs: bigint }[]>`
          ${deleteBatch} RETURNING "sourceAccountId", "eventTimeMs"
        `;
        const accounts = new Map<string, bigint[]>();
        for (const { sourceAccountId, eventTimeMs } of rows) {
          if (!sourceAccountId) continue;
          const times = accounts.get(sourceAccountId) ?? [];
          times.push(eventTimeMs);
          accounts.set(sourceAccountId, times);
        }
        for (const [accountId, times] of accounts) await invalidateDnsRankingHours(tx, accountId, times);
        return rows.length;
      }) : await prisma.$executeRaw(deleteBatch);
      total += deleted;
    } while (deleted === pruneBatchSize);
  }
  await prisma.gatewayLogExplorerWindow.deleteMany({
    where: { endMs: { lt: cutoff }, status: { in: ['SUCCESS', 'GAP'] } },
  });
  return total;
}
