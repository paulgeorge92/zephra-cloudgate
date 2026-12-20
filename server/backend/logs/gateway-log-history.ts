import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma.service';
import { cronJobDefinitions } from '../cron/cron.jobs';
import {
  gatewayImportCategories, type GatewayImportCategory, type GatewayLogHistoryAttempt,
  type GatewayLogHistoryPage, type GatewayNotificationDeliveryStatus,
} from '../shared/types';

const pageSize = 15;
const attemptStatuses: Record<string, GatewayLogHistoryAttempt['status']> = {
  SUCCESS: 'success', PENDING_RETRY: 'pendingRetry', SKIPPED: 'skipped', INTERRUPTED: 'interrupted',
  GAP: 'gap', QUEUED: 'queued', RUNNING: 'running',
  CANCELLED: 'cancelled',
};

export async function readGatewayHistory(
  prisma: PrismaService, accountId: string, cursor?: string, activeId?: string,
): Promise<GatewayLogHistoryPage> {
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^[\w-]{1,128}$/.test(cursor))) {
    throw new BadRequestException('Invalid import history cursor.');
  }
  const scope = { accountId, job_name: cronJobDefinitions.cloudflare24HrLogs.name };
  return prisma.$transaction(async tx => {
    if (cursor && !await tx.logImportHistory.findFirst({ where: { ...scope, id: cursor }, select: { id: true } })) {
      throw new BadRequestException('Invalid import history cursor.');
    }
    const rows = await tx.logImportHistory.findMany({
      where: scope, orderBy: [{ started_at: 'desc' }, { id: 'desc' }], take: pageSize + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const shown = rows.slice(0, pageSize);
    const runIds = shown.map(row => row.id);
    const attempts = await tx.gatewayLogImportAttempt.findMany({ where: { runId: { in: runIds } } });
    const windows = await tx.gatewayLogImportWindow.findMany({ where: { accountId, runId: { in: runIds } } });
    const explorer = await tx.gatewayLogExplorerWindow.findMany({ where: { accountId, runId: { in: runIds }, kind: { not: 'replay' } } });
    const deliveries = await tx.gatewayNotificationDelivery.findMany({
      where: { accountId, runId: { in: runIds }, channel: { in: ['email', 'telegram'] } },
      orderBy: { channel: 'asc' }, select: { runId: true, channel: true, status: true, failure: true },
    });
    const now = new Date();
    return {
      runs: shown.map(row => {
        const windowsByKey = new Map<string, GatewayLogHistoryAttempt>();
        for (const window of windows.filter(window => window.runId === row.id)) {
          if (!gatewayImportCategories.includes(window.category as GatewayImportCategory)) continue;
          const from = window.windowStart.toISOString();
          windowsByKey.set(`${window.category}:${from}`, {
            category: window.category as GatewayImportCategory, from, to: window.windowEnd.toISOString(), attempts: window.attempts,
            status: window.status === 'RUNNING' && window.leaseUntil && window.leaseUntil > now
              ? 'running' : attemptStatuses[window.status] ?? 'interrupted',
            startedAt: null, finishedAt: window.finishedAt?.toISOString() ?? null, reason: window.lastError,
          });
        }
        for (const window of explorer.filter(window => window.runId === row.id)) {
          if (!gatewayImportCategories.includes(window.category as GatewayImportCategory)) continue;
          const from = new Date(Number(window.startMs)).toISOString();
          windowsByKey.set(window.category + ':' + from, {
            category: window.category as GatewayImportCategory, from, to: new Date(Number(window.endMs)).toISOString(),
            attempts: window.attempts, status: window.status === 'RUNNING' && row.leaseUntil && row.leaseUntil > now
              ? 'running' : attemptStatuses[window.status] ?? 'interrupted',
            startedAt: window.startedAt.toISOString(), finishedAt: window.finishedAt?.toISOString() ?? null, reason: window.lastError,
            sourceCountStart: window.sourceCountStart?.toString() ?? null,
            sourceCountEnd: window.sourceCountEnd?.toString() ?? null,
            storedCount: window.storedCount?.toString() ?? null,
          });
        }
        for (const attempt of attempts.filter(attempt => attempt.runId === row.id)) {
          const status = attempt.status === 'RUNNING' && (!row.leaseUntil || row.leaseUntil <= now)
            ? 'interrupted' : attemptStatuses[attempt.status];
          if (!status || !gatewayImportCategories.includes(attempt.category as GatewayImportCategory)) continue;
          const from = attempt.windowStart.toISOString();
          windowsByKey.set(`${attempt.category}:${from}`, {
            category: attempt.category as GatewayImportCategory, from, to: attempt.windowEnd.toISOString(), attempts: attempt.attempts,
            status, startedAt: attempt.startedAt?.toISOString() ?? null, finishedAt: attempt.finishedAt?.toISOString() ?? null,
            reason: attempt.reason, phase: attempt.phase,
            cursorAt: attempt.cursorAt, lastActivityAt: attempt.lastActivityAt?.toISOString() ?? null,
            sourceCountStart: attempt.sourceCountStart?.toString() ?? null,
            sourceCountEnd: attempt.sourceCountEnd?.toString() ?? null,
            storedCount: attempt.storedCount?.toString() ?? null,
            fetched: attempt.fetched, inserted: attempt.inserted,
            duplicates: attempt.duplicates, ignored: attempt.ignored,
          });
        }
        const outcomes = Array.from(windowsByKey.values()).sort((left, right) =>
          left.from.localeCompare(right.from) || gatewayImportCategories.indexOf(left.category) - gatewayImportCategories.indexOf(right.category));
        const active = row.id === activeId || (row.leaseUntil !== null && row.leaseUntil > now) || outcomes.some(window => window.status === 'running');
        const status = row.status === 'SUCCESS' ? 'success' : row.status === 'PARTIAL' ? 'partial' :
          row.status === 'FAILED' ? 'failed' : row.status === 'CANCELLED' ? 'cancelled' :
          row.status === 'CANCELLING' ? 'cancelling' : active ? 'running' : 'interrupted';
        return {
          id: row.id, trigger: row.trigger === 'manual' || row.trigger === 'scheduled' ? row.trigger : null, status,
          startedAt: row.started_at.toISOString(), finishedAt: row.completed_at?.toISOString() ?? null,
          message: row.message, windows: outcomes,
          range: row.rangeStartMs !== null && row.rangeEndMs !== null
            ? { from: new Date(Number(row.rangeStartMs)).toISOString(), to: new Date(Number(row.rangeEndMs)).toISOString() }
            : null,
          deliveries: deliveries.filter(delivery => delivery.runId === row.id).map(({ channel, status, failure }) =>
            ({ channel, status, failure }) as GatewayNotificationDeliveryStatus),
        };
      }),
      nextCursor: rows.length > pageSize ? shown.at(-1)?.id ?? null : null,
    };
  }, { maxWait: 10_000, timeout: 15_000 });
}
