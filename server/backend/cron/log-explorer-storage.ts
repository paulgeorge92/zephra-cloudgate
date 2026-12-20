import { Prisma, type GatewayLogExplorerWindow } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import { invalidateDnsRankingHours } from '../logs/gateway-dns-ranking-store';
import { gatewayLogRetentionCutoff, gatewayLogTableNames, networkSessionTable } from '../logs/gateway-log-retention';
import type { GatewayImportCategory } from '../shared/types';
import { explorerIso } from '../cloudflare/log-explorer';
import type { ExplorerRecord } from '../cloudflare/log-explorer-records';
import { dirtyAnalyticsDates, relatedSessionEnds } from '../analytics/analytics-dirty';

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
    const changedTimes: bigint[] = [];
    const changedSessions: string[] = [];
    if (keep.length) {
      const fields = Object.keys(keep[0]);
      const columns = Prisma.join(fields.map(identifier));
      const batchSize = Math.floor(900 / fields.length);
      for (let offset = 0; offset < keep.length; offset += batchSize) {
        const values = keep.slice(offset, offset + batchSize).map(row =>
          Prisma.sql`(${Prisma.join(fields.map(field => typeof row[field] === 'boolean' ? Number(row[field]) : row[field]))})`);
        const statement = Prisma.sql`INSERT INTO ${table} (${columns}) VALUES ${Prisma.join(values)} ON CONFLICT ("id") DO NOTHING`;
        const changed = await tx.$queryRaw<{ eventTimeMs: bigint; sessionKey: string | null; sessionEndMs: bigint | null }[]>`
          ${statement} RETURNING "eventTimeMs",
            ${category === 'network' || category === 'http' ? Prisma.sql`"session_id"` : category === 'sessions' ? Prisma.sql`"sessionId"` : Prisma.sql`NULL`} AS "sessionKey",
            ${category === 'sessions' ? Prisma.sql`"sessionEndMs"` : Prisma.sql`NULL`} AS "sessionEndMs"
        `;
        inserted += changed.length;
        for (const row of changed) {
          changedTimes.push(row.sessionEndMs ?? row.eventTimeMs);
          if (category === 'dns') dnsTimes.push(row.eventTimeMs);
          if (row.sessionKey && category !== 'dns') changedSessions.push(row.sessionKey);
        }
      }
    }
    await invalidateDnsRankingHours(tx, window.accountId, dnsTimes);
    if (changedSessions.length) changedTimes.push(...await relatedSessionEnds(tx, window.accountId, changedSessions));
    await dirtyAnalyticsDates(tx, window.accountId, changedTimes);
    const duplicates = keep.length - inserted;
    const ignored = rows.length - keep.length;
    await tx.gatewayLogExplorerWindow.update({
      where: explorerWindowKey(window),
      data: { cursorAt: explorerIso(to), slices: { increment: 1 }, fetched: { increment: rows.length },
        inserted: { increment: inserted }, duplicates: { increment: duplicates }, ignored: { increment: ignored } },
    });
    await tx.gatewayLogImportAttempt.upsert({
      where: { runId_category_windowStart: { runId: window.runId, category,
        windowStart: new Date(Number(window.startMs)) } },
      create: { runId: window.runId, category, windowStart: new Date(Number(window.startMs)),
        windowEnd: new Date(Number(window.endMs)), attempts: window.attempts,
        status: 'RUNNING', phase: 'FETCHING', startedAt: window.startedAt,
        cursorAt: explorerIso(to), fetched: rows.length, inserted, duplicates, ignored, lastActivityAt: new Date() },
      update: { phase: 'FETCHING', cursorAt: explorerIso(to), fetched: { increment: rows.length },
        inserted: { increment: inserted }, duplicates: { increment: duplicates }, ignored: { increment: ignored },
        lastActivityAt: new Date() },
    });
    return { inserted, duplicates, ignored };
  }, { maxWait: 10_000, timeout: 30_000 });
}
