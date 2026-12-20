import { randomUUID } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import { logServerError } from '../shared/server-logging';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import type { GatewayLogFilters, GatewayLogRanking } from '../shared/types';
import { gatewayActionSql } from './gateway-log-actions';
import { gatewayLogPolicySql } from './gateway-log-filters';
import type { GatewayLogRange } from './gateway-log-range';
import { dnsRankingDayMs, dnsRankingEnabled, dnsRankingHourMs } from './gateway-dns-ranking-store';

const rankingDays = [1, 7, 30, 365];
const refreshLeaseMs = 3 * 60_000;
const rebuildBatchMs = 6 * dnsRankingHourMs;
const maxRawRanges = 32;
const maxRawDurationMs = 2 * dnsRankingDayMs;
export const gatewayRankingLimit = 5;

type Bounds = Pick<GatewayLogRange, 'start' | 'end'>;
type Entries = GatewayLogRanking['entries'];
type PolicyCount = { value: string; count: bigint };
type HourCount = PolicyCount & { hourMs: bigint };
type Snapshot = Bounds & {
  days: number;
  firstEvent: number | null;
  nextEvent: number | null;
  entries: Entries;
};

const hourStart = (time: number) => Math.floor(time / dnsRankingHourMs) * dnsRankingHourMs;

export function usesDnsPolicySummary({ days }: GatewayLogRange, filters?: GatewayLogFilters) {
  return dnsRankingEnabled() && rankingDays.includes(days) &&
    !filters?.actions.length && !filters?.email && !filters?.deviceId && !filters?.policyId && !filters?.target && !filters?.userId;
}

function rawPolicyCounts(accountId: string, { start, end }: Bounds, byHour = false) {
  const hour = byHour
    ? Prisma.sql`("eventTimeMs" / ${BigInt(dnsRankingHourMs)}) * ${BigInt(dnsRankingHourMs)} AS "hourMs",`
    : Prisma.empty;
  return Prisma.sql`
    SELECT ${byHour ? Prisma.sql`"hourMs",` : Prisma.empty} "value", COUNT(*) AS "count"
    FROM (
      SELECT ${hour} ${gatewayLogPolicySql('dns')} AS "value"
      FROM "CloudflareDNSLog"
      WHERE "sourceAccountId" = ${accountId} AND "eventTimeMs" >= ${BigInt(start)} AND "eventTimeMs" < ${BigInt(end)}
        AND ${gatewayActionSql('dns')} = 'Block'
    )
    WHERE length("value") BETWEEN 1 AND 255
    GROUP BY ${byHour ? Prisma.sql`"hourMs",` : Prisma.empty} "value"
  `;
}

function readTopPolicies(db: Pick<PrismaService, '$queryRaw'>, counts: Prisma.Sql) {
  return db.$queryRaw<PolicyCount[]>`
    SELECT "value", SUM("count") AS "count" FROM (${counts})
    GROUP BY "value" ORDER BY "count" DESC, "value" LIMIT ${gatewayRankingLimit}
  `.then(rows => rows.map(({ value, count }) => ({ value, count: Number(count) })));
}

export function readRawDnsPolicyRanking(db: Pick<PrismaService, '$queryRaw'>, accountId: string, bounds: Bounds) {
  return readTopPolicies(db, rawPolicyCounts(accountId, bounds));
}

async function readHourlyRanking(tx: Prisma.TransactionClient, accountId: string, bounds: Bounds) {
  const { start, end } = bounds;
  const firstHour = BigInt(Math.ceil(start / dnsRankingHourMs) * dnsRankingHourMs);
  const lastHour = BigInt(hourStart(end));
  const hours = await tx.gatewayDnsRankingHour.findMany({
    where: { accountId, hourMs: { gte: firstHour, lt: lastHour }, counts: { not: null } },
    orderBy: { hourMs: 'asc' }, select: { hourMs: true },
  });
  if (!hours.length) return undefined;

  // Every missing or dirty hour belongs in a raw range. Adjacent gaps share an index seek.
  const rawRanges: Bounds[] = [];
  let cursor = start;
  for (const { hourMs } of hours) {
    const hour = Number(hourMs);
    if (cursor < hour) rawRanges.push({ start: cursor, end: hour });
    cursor = hour + dnsRankingHourMs;
  }
  if (cursor < end) rawRanges.push({ start: cursor, end });
  if (rawRanges.length > maxRawRanges) return undefined;
  let rawDuration = rawRanges.reduce((total, range) => total + range.end - range.start, 0);
  if (rawDuration > maxRawDurationMs) {
    // A quiet account may have long empty edges outside the hours we backfilled.
    const edges = [rawRanges[0], rawRanges.at(-1)!];
    for (const range of new Set(edges)) {
      const from = await readEventAtEdge(tx, accountId, range.start, range.end);
      const to = from === null ? null : await readEventAtEdge(tx, accountId, from, range.end, 'desc');
      rawDuration -= range.end - range.start;
      range.start = from ?? range.end;
      range.end = to === null ? range.start : to + 1;
      rawDuration += range.end - range.start;
    }
    if (rawDuration > maxRawDurationMs) return undefined;
  }

  const hourlyCounts = Prisma.sql`
    SELECT json_extract(item.value, '$[0]') AS "value", CAST(json_extract(item.value, '$[1]') AS INTEGER) AS "count"
    FROM "GatewayDnsRankingHour" AS hours, json_each(hours."counts") AS item
    WHERE hours."accountId" = ${accountId} AND hours."hourMs" >= ${firstHour} AND hours."hourMs" < ${lastHour}
      AND hours."counts" IS NOT NULL
  `;
  const rawCounts = rawRanges.filter(range => range.start < range.end).map(range => rawPolicyCounts(accountId, range));
  return readTopPolicies(tx, Prisma.join([hourlyCounts, ...rawCounts], ' UNION ALL '));
}

export async function readDnsPolicyRanking(prisma: PrismaService, accountId: string, range: GatewayLogRange): Promise<Entries> {
  try {
    const entries = await prisma.$transaction(async tx => {
      const state = await tx.gatewayDnsRankingRefresh.findUnique({ where: { accountId } });
      if (state?.snapshots && state.revision === state.publishedRevision) {
        const snapshots = JSON.parse(state.snapshots) as Snapshot[];
        // The interval can advance without changing the answer until its first/last event changes.
        const cached = snapshots.find(snapshot => snapshot.days === range.days &&
          range.start >= snapshot.start && range.end >= snapshot.end &&
          (snapshot.firstEvent === null || range.start <= snapshot.firstEvent) &&
          (snapshot.nextEvent === null || range.end <= snapshot.nextEvent));
        if (cached) return cached.entries;
      }
      return readHourlyRanking(tx, accountId, range);
    }, { maxWait: 10_000, timeout: 30_000 });
    if (entries) return entries;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2028') {
      throw new ServiceUnavailableException('DNS policy rankings are temporarily busy. Retry shortly.');
    }
    logServerError('GatewayDnsRanking.readDnsPolicyRanking', error, { severity: 'warn', stage: 'fall back to raw ranking' });
  }
  return readRawDnsPolicyRanking(prisma, accountId, range);
}

async function rebuildHours(tx: Prisma.TransactionClient, accountId: string, start: number, end: number) {
  const rows = await tx.$queryRaw<HourCount[]>(rawPolicyCounts(accountId, { start, end }, true));
  const counts = new Map<number, [string, number][]>();
  for (const { hourMs, value, count } of rows) {
    const hour = Number(hourMs);
    const entries = counts.get(hour) ?? [];
    entries.push([value, Number(count)]);
    counts.set(hour, entries);
  }
  const values: Prisma.Sql[] = [];
  for (let hour = start; hour < end; hour += dnsRankingHourMs) {
    values.push(Prisma.sql`(${accountId}, ${BigInt(hour)}, ${JSON.stringify(counts.get(hour) ?? [])})`);
  }
  await tx.$executeRaw`
    INSERT INTO "GatewayDnsRankingHour" ("accountId", "hourMs", "counts") VALUES ${Prisma.join(values)}
    ON CONFLICT ("accountId", "hourMs") DO UPDATE SET "counts" = excluded."counts"
  `;
}

async function readEventAtEdge(
  tx: Pick<PrismaService, 'cloudflareDNSLog'>, accountId: string, start: number, end?: number, order: 'asc' | 'desc' = 'asc',
) {
  const row = await tx.cloudflareDNSLog.findFirst({
    where: { sourceAccountId: accountId, eventTimeMs: { gte: BigInt(start), lt: end === undefined ? undefined : BigInt(end) } },
    orderBy: { eventTimeMs: order }, select: { eventTimeMs: true },
  });
  return row?.eventTimeMs == null ? null : Number(row.eventTimeMs);
}

export async function refreshDnsPolicyRankings(
  prisma: PrismaService, accountId: string, slot: Date, shouldStop: () => boolean,
) {
  const end = Date.now();
  const slotMs = BigInt(slot.getTime());
  const leaseToken = randomUUID();
  const scope = { accountId, leaseToken };
  const claimed = await prisma.$executeRaw`
    INSERT INTO "GatewayDnsRankingRefresh" ("accountId", "leaseToken", "leaseUntilMs")
    VALUES (${accountId}, ${leaseToken}, ${BigInt(end + refreshLeaseMs)})
    ON CONFLICT ("accountId") DO UPDATE SET "leaseToken" = excluded."leaseToken", "leaseUntilMs" = excluded."leaseUntilMs"
    WHERE ("lastSlotMs" IS NULL OR "lastSlotMs" < ${slotMs}) AND ("leaseUntilMs" IS NULL OR "leaseUntilMs" <= ${BigInt(end)})
  `;
  if (!claimed) {
    const state = await prisma.gatewayDnsRankingRefresh.findUnique({ where: { accountId }, select: { lastSlotMs: true } });
    return state?.lastSlotMs != null && state.lastSlotMs >= slotMs ? 'current' : 'busy';
  }

  async function renew(tx: Prisma.TransactionClient) {
    const now = Date.now();
    const own = await tx.gatewayDnsRankingRefresh.updateMany({
      where: { ...scope, leaseUntilMs: { gt: BigInt(now) } }, data: { leaseUntilMs: BigInt(now + refreshLeaseMs) },
    });
    return own.count === 1;
  }

  try {
    const cutoff = end - rankingDays[rankingDays.length - 1] * dnsRankingDayMs;
    const firstEvent = await readEventAtEdge(prisma, accountId, cutoff, end);
    const firstHour = hourStart(firstEvent ?? end);
    const lastHour = hourStart(end);
    const previous = await prisma.gatewayDnsRankingHour.findMany({
      where: { accountId, hourMs: { gte: BigInt(firstHour), lt: BigInt(lastHour) }, counts: { not: null } }, select: { hourMs: true },
    });
    const ready = new Set(previous.map(({ hourMs }) => Number(hourMs)));
    for (let start = firstHour; start < lastHour;) {
      if (ready.has(start)) {
        start += dnsRankingHourMs;
        continue;
      }
      if (shouldStop()) return 'stopped';
      let through = start + dnsRankingHourMs;
      while (through < lastHour && through - start < rebuildBatchMs && !ready.has(through)) through += dnsRankingHourMs;
      const rebuilt = await prisma.$transaction(async tx => {
        if (!await renew(tx)) return false;
        await rebuildHours(tx, accountId, start, through);
        return true;
      });
      if (!rebuilt) return 'busy';
      start = through;
      // Next.js patches timers/promises.setImmediate in the shared server process.
      // Its development patch can recurse after module reloads, so yield through
      // the ordinary timer queue while continuing the bounded ranking rebuild.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }

    if (shouldStop()) return 'stopped';
    return await prisma.$transaction(async tx => {
      if (!await renew(tx)) return 'busy';
      const { revision } = await tx.gatewayDnsRankingRefresh.findUniqueOrThrow({ where: { accountId }, select: { revision: true } });
      const nextEvent = await readEventAtEdge(tx, accountId, end);
      const snapshots: Snapshot[] = [];
      for (const days of rankingDays) {
        const start = end - days * dnsRankingDayMs;
        snapshots.push({ days, start, end, nextEvent,
          firstEvent: await readEventAtEdge(tx, accountId, start, end),
          entries: await readHourlyRanking(tx, accountId, { start, end }) ?? await readRawDnsPolicyRanking(tx, accountId, { start, end }),
        });
      }
      await tx.gatewayDnsRankingHour.deleteMany({ where: { accountId, hourMs: { lt: BigInt(hourStart(cutoff)) } } });
      await tx.gatewayDnsRankingRefresh.update({
        where: { accountId }, data: { lastSlotMs: slotMs, publishedRevision: revision, snapshots: JSON.stringify(snapshots) },
      });
      return 'refreshed';
    }, { timeout: 30_000 });
  } finally {
    await prisma.gatewayDnsRankingRefresh.updateMany({ where: scope, data: { leaseToken: null, leaseUntilMs: null } });
  }
}
