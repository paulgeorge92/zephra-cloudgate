import type { GatewayLogImportWindow } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import type { GatewayLogCategory } from '../shared/types';
import { saveGatewayLogCheckpoint } from './gateway-log-storage';

const windowMs = 24 * 60 * 60 * 1000;
export const gatewayLogLeaseMs = 3 * 60 * 1000;
const minuteMs = 60_000;

export type ClaimedGatewayLogWindow = Pick<GatewayLogImportWindow, 'accountId' | 'windowStart' | 'windowEnd' | 'attempts' | 'runId'> & {
  category: GatewayLogCategory;
  startedAt?: Date;
};

type ClaimResult =
  | { status: 'claimed'; window: ClaimedGatewayLogWindow }
  | { status: 'waiting'; window: ClaimedGatewayLogWindow }
  | { status: 'skipped'; window: ClaimedGatewayLogWindow; reason: string };

export async function claimGatewayLogWindow(
  prisma: PrismaService, account: string, category: GatewayLogCategory, cutoff: Date, runId: string, retryPending = true,
): Promise<ClaimResult | null> {
  const accountId = account.toLowerCase();
  const cycleAt = new Date(Math.floor(cutoff.getTime() / minuteMs) * minuteMs);
  const latest = await prisma.gatewayLogImportWindow.findFirst({
    where: { accountId, category }, orderBy: { windowStart: 'desc' },
  });
  if (latest && (latest.status === 'RUNNING' || latest.status === 'PENDING_RETRY')) {
    if (!retryPending) return { status: 'waiting', window: { ...latest, category } };
    return claimRetry(prisma, { ...latest, category }, runId, cycleAt);
  }
  const checkpoint = latest ? undefined : await prisma.gatewayLogCheckpoint.findUnique({
    where: { accountId_category: { accountId, category } },
  });
  const windowStart = latest?.windowEnd ?? checkpoint?.windowEnd ?? new Date(cutoff.getTime() - windowMs);
  if (windowStart >= cutoff) return null;
  const windowEnd = new Date(Math.min(cutoff.getTime(), windowStart.getTime() + windowMs));
  const from = sqliteTimestamp(windowStart);
  const startedAt = new Date();
  const until = sqliteTimestamp(new Date(startedAt.getTime() + gatewayLogLeaseMs));
  // A single SQLite write protects the next boundary, even when two instances read an empty history.
  const inserted = await prisma.$executeRaw`
    INSERT INTO "GatewayLogImportWindow" ("accountId", "category", "windowStart", "windowEnd", "status", "attempts", "runId", "cycleAt", "leaseUntil")
    SELECT ${accountId}, ${category}, ${from}, ${sqliteTimestamp(windowEnd)}, 'RUNNING', 1, ${runId}, ${sqliteTimestamp(cycleAt)}, ${until}
    WHERE NOT EXISTS (
      SELECT 1 FROM "GatewayLogImportWindow"
      WHERE "accountId" = ${accountId} AND "category" = ${category}
        AND ("windowEnd" > ${from} OR "status" IN ('RUNNING', 'PENDING_RETRY'))
    )
    ON CONFLICT ("accountId", "category", "windowStart") DO NOTHING
  `;
  return inserted ? { status: 'claimed', window: { accountId, category, windowStart, windowEnd, runId, attempts: 1, startedAt } } : null;
}

async function claimRetry(
  prisma: PrismaService, previous: GatewayLogImportWindow & { category: GatewayLogCategory }, runId: string, cycleAt: Date,
): Promise<ClaimResult | null> {
  const now = new Date();
  if (previous.cycleAt >= cycleAt || (previous.status === 'RUNNING' && previous.leaseUntil && previous.leaseUntil > now)) return null;
  const where = { ...ownedWindow(previous), status: previous.status, leaseUntil: previous.leaseUntil };
  if (previous.attempts >= 2) {
    const reason = 'The retry was interrupted before it finished.';
    return prisma.$transaction(async tx => {
      const { count } = await tx.gatewayLogImportWindow.updateMany({
        where, data: { status: 'SKIPPED', leaseUntil: null, finishedAt: now, lastError: reason },
      });
      if (!count) return null;
      await recordAttempt(tx, previous, 'INTERRUPTED', reason, now);
      await recordAttempt(tx, { ...previous, runId }, 'SKIPPED', reason, now);
      return { status: 'skipped', window: previous, reason };
    });
  }
  const attempts = previous.attempts + 1;
  return prisma.$transaction(async tx => {
    const { count } = await tx.gatewayLogImportWindow.updateMany({
      where,
      data: { runId, cycleAt, status: 'RUNNING', attempts, leaseUntil: new Date(now.getTime() + gatewayLogLeaseMs), finishedAt: null },
    });
    if (!count) return null;
    if (previous.status === 'RUNNING') await recordAttempt(tx, previous, 'INTERRUPTED', 'The import window stopped before it finished.', now);
    return { status: 'claimed', window: { ...previous, runId, attempts, startedAt: now } };
  });
}

export async function renewGatewayLogWindow(prisma: PrismaService, window: ClaimedGatewayLogWindow) {
  const leaseUntil = new Date(Date.now() + gatewayLogLeaseMs);
  await prisma.$transaction(async tx => {
    const { count } = await tx.gatewayLogImportWindow.updateMany({ where: ownedWindow(window), data: { leaseUntil } });
    verifyWindowOwnership(count);
    await tx.logImportHistory.updateMany({ where: { id: window.runId, status: 'STARTED' }, data: { leaseUntil } });
  });
}

export async function completeGatewayLogWindow(prisma: PrismaService, window: ClaimedGatewayLogWindow) {
  const finishedAt = new Date();
  await prisma.$transaction(async tx => {
    const { count } = await tx.gatewayLogImportWindow.updateMany({
      where: ownedWindow(window),
      data: { status: 'SUCCESS', leaseUntil: null, lastError: null, finishedAt },
    });
    verifyWindowOwnership(count);
    await saveGatewayLogCheckpoint(tx, window.accountId, window.category, window.windowEnd, finishedAt);
    await recordAttempt(tx, window, 'SUCCESS', null, finishedAt);
  });
}

export async function failGatewayLogWindow(prisma: PrismaService, window: ClaimedGatewayLogWindow, reason: string) {
  const status = window.attempts === 1 ? 'PENDING_RETRY' : 'SKIPPED';
  const finishedAt = new Date();
  await prisma.$transaction(async tx => {
    const { count } = await tx.gatewayLogImportWindow.updateMany({
      where: ownedWindow(window),
      data: { status, leaseUntil: null, lastError: reason, finishedAt },
    });
    verifyWindowOwnership(count);
    await recordAttempt(tx, window, status, reason, finishedAt);
  });
  return status;
}

async function recordAttempt(
  prisma: Pick<PrismaService, 'gatewayLogImportAttempt'>, window: ClaimedGatewayLogWindow,
  status: 'SUCCESS' | 'PENDING_RETRY' | 'SKIPPED' | 'INTERRUPTED', reason: string | null, finishedAt: Date,
) {
  const { runId, category, windowStart, windowEnd, attempts, startedAt } = window;
  await prisma.gatewayLogImportAttempt.upsert({
    where: { runId_category_windowStart: { runId, category, windowStart } },
    create: { runId, category, windowStart, windowEnd, attempts, startedAt, status, reason, finishedAt },
    update: { status, reason, finishedAt },
  });
}

function ownedWindow(window: ClaimedGatewayLogWindow) {
  return {
    accountId: window.accountId, category: window.category, windowStart: window.windowStart,
    attempts: window.attempts, runId: window.runId, status: 'RUNNING',
  };
}

function verifyWindowOwnership(count: number) {
  if (count !== 1) throw new Error('The traffic log window changed while the import was running.');
}

function sqliteTimestamp(date: Date) {
  // Match the Prisma SQLite adapter's representation so ORM filters match raw inserts.
  return date.toISOString().replace('Z', '+00:00');
}
