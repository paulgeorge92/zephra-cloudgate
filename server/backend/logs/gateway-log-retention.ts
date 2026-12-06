import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';

const dayMs = 86_400_000;
const retentionDays = 365;
const pruneBatchSize = 1000;

export const gatewayLogTableNames = {
  dns: 'CloudflareDNSLog',
  network: 'CloudflareNetworkLog',
  http: 'CloudflareHTTPLog',
} as const;

export function gatewayLogRetentionCutoff(now = new Date()) {
  return BigInt(now.getTime() - retentionDays * dayMs);
}

export async function pruneGatewayLogs(prisma: PrismaService, now = new Date()) {
  const cutoff = gatewayLogRetentionCutoff(now);
  let total = 0;
  for (const tableName of Object.values(gatewayLogTableNames)) {
    const table = Prisma.raw(`"${tableName}"`);
    let deleted: number;
    do {
      deleted = await prisma.$executeRaw`
        DELETE FROM ${table} WHERE "id" IN (
          SELECT "id" FROM ${table}
          WHERE "eventTimeMs" < ${cutoff}
          ORDER BY "eventTimeMs", "id"
          LIMIT ${pruneBatchSize}
        )
      `;
      total += deleted;
    } while (deleted === pruneBatchSize);
  }
  return total;
}
