import { Prisma, type GatewayLogExplorerWindow } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import { invalidateDnsRankingHours } from '../logs/gateway-dns-ranking-store';
import { gatewayLogRetentionCutoff, gatewayLogTableNames, networkSessionTable } from '../logs/gateway-log-retention';
import type { GatewayImportCategory } from '../shared/types';
import { explorerIso } from '../cloudflare/log-explorer';
import type { ExplorerRecord } from '../cloudflare/log-explorer-records';

export const explorerLeaseMs = 180_000n;
export const dayMs = 86_400_000n;
export const hourMs = 3_600_000n;
export const explorerWindowKey = ({ accountId, category, kind, endMs }: GatewayLogExplorerWindow) =>
  ({ accountId_category_kind_endMs: { accountId, category, kind, endMs } });

export async function acquireExplorerLease(
  prisma: PrismaService, accountId: string, token: string, cutoverMs: bigint, firstSlotMs: bigint,
) {
  const now = BigInt(Date.now());
  const claimed = await prisma.$executeRaw`
    INSERT INTO "GatewayLogExplorerState" ("accountId", "cutoverMs", "firstSlotMs", "leaseToken", "leaseUntilMs")
    VALUES (${accountId}, ${cutoverMs}, ${firstSlotMs}, ${token}, ${now + explorerLeaseMs})
    ON CONFLICT ("accountId") DO UPDATE SET "leaseToken" = excluded."leaseToken", "leaseUntilMs" = excluded."leaseUntilMs"
    WHERE "GatewayLogExplorerState"."leaseUntilMs" IS NULL OR "GatewayLogExplorerState"."leaseUntilMs" <= ${now}
  `;
  return claimed ? prisma.gatewayLogExplorerState.findUniqueOrThrow({ where: { accountId } }) : null;
}

export async function renewExplorerLease(tx: Pick<Prisma.TransactionClient, 'gatewayLogExplorerState' | 'logImportHistory'>, accountId: string, token: string) {
  const now = BigInt(Date.now());
  const until = now + explorerLeaseMs;
  const { count } = await tx.gatewayLogExplorerState.updateMany({
    where: { accountId, leaseToken: token, leaseUntilMs: { gt: now } }, data: { leaseUntilMs: until },
  });
  if (count !== 1) throw new Error('CloudGate lost the Log Explorer import lease.');
  await tx.logImportHistory.updateMany({ where: { id: token, status: 'STARTED' }, data: { leaseUntil: new Date(Number(until)) } });
}

function identifier(field: string) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(field)) throw new Error('Invalid Log Explorer storage field.');
  return Prisma.raw('"' + field + '"');
}

export async function saveExplorerSlice(
  prisma: PrismaService, window: GatewayLogExplorerWindow, to: bigint, rows: ExplorerRecord[], acceptedAfterMs: bigint,
) {
  const cutoff = gatewayLogRetentionCutoff();
  const keep = rows.filter(row => row.eventTimeMs >= cutoff && row.eventTimeMs >= acceptedAfterMs);
  const category = window.category as GatewayImportCategory;
  const table = identifier(category === 'sessions' ? networkSessionTable : gatewayLogTableNames[category]);
  return prisma.$transaction(async tx => {
    await renewExplorerLease(tx, window.accountId, window.runId);
    let inserted = 0;
    const dnsTimes: bigint[] = [];
    if (keep.length) {
      const fields = Object.keys(keep[0]);
      const columns = Prisma.join(fields.map(identifier));
      const batchSize = Math.floor(900 / fields.length);
      for (let offset = 0; offset < keep.length; offset += batchSize) {
        const values = keep.slice(offset, offset + batchSize).map(row =>
          Prisma.sql`(${Prisma.join(fields.map(field => typeof row[field] === 'boolean' ? Number(row[field]) : row[field]))})`);
        const statement = Prisma.sql`INSERT INTO ${table} (${columns}) VALUES ${Prisma.join(values)} ON CONFLICT ("id") DO NOTHING`;
        if (category === 'dns') {
          const changed = await tx.$queryRaw<{ eventTimeMs: bigint }[]>`${statement} RETURNING "eventTimeMs"`;
          inserted += changed.length;
          for (const row of changed) dnsTimes.push(row.eventTimeMs);
        } else {
          inserted += await tx.$executeRaw(statement);
        }
      }
    }
    await invalidateDnsRankingHours(tx, window.accountId, dnsTimes);
    const duplicates = keep.length - inserted;
    const ignored = rows.length - keep.length;
    await tx.gatewayLogExplorerWindow.update({
      where: explorerWindowKey(window),
      data: { cursorAt: explorerIso(to), slices: { increment: 1 }, fetched: { increment: rows.length },
        inserted: { increment: inserted }, duplicates: { increment: duplicates }, ignored: { increment: ignored } },
    });
    return { inserted, duplicates, ignored };
  }, { maxWait: 10_000, timeout: 30_000 });
}
