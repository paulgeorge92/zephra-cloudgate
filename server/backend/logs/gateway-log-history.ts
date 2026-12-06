import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma.service';
import { cronJobDefinitions } from '../cron/cron.jobs';
import {
  gatewayLogCategories, type GatewayLogCategory, type GatewayLogHistoryAttempt,
  type GatewayLogHistoryPage, type GatewayNotificationDeliveryStatus,
} from '../shared/types';

const pageSize = 15;
const attemptStatuses: Record<string, GatewayLogHistoryAttempt['status']> = {
  SUCCESS: 'success', PENDING_RETRY: 'pendingRetry', SKIPPED: 'skipped', INTERRUPTED: 'interrupted',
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
    const deliveries = await tx.gatewayNotificationDelivery.findMany({
      where: { accountId, runId: { in: runIds }, channel: { in: ['email', 'telegram'] } },
      orderBy: { channel: 'asc' }, select: { runId: true, channel: true, status: true, failure: true },
    });
    const now = new Date();
    return {
      runs: shown.map(row => {
        const windowsByKey = new Map<string, GatewayLogHistoryAttempt>();
        for (const window of windows.filter(window => window.runId === row.id)) {
          if (!gatewayLogCategories.includes(window.category as GatewayLogCategory)) continue;
          const from = window.windowStart.toISOString();
          windowsByKey.set(`${window.category}:${from}`, {
            category: window.category as GatewayLogCategory, from, to: window.windowEnd.toISOString(), attempts: window.attempts,
            status: window.status === 'RUNNING' && window.leaseUntil && window.leaseUntil > now
              ? 'running' : attemptStatuses[window.status] ?? 'interrupted',
            startedAt: null, finishedAt: window.finishedAt?.toISOString() ?? null, reason: window.lastError,
          });
        }
        for (const attempt of attempts.filter(attempt => attempt.runId === row.id)) {
          const status = attemptStatuses[attempt.status];
          if (!status || !gatewayLogCategories.includes(attempt.category as GatewayLogCategory)) continue;
          const from = attempt.windowStart.toISOString();
          windowsByKey.set(`${attempt.category}:${from}`, {
            category: attempt.category as GatewayLogCategory, from, to: attempt.windowEnd.toISOString(), attempts: attempt.attempts,
            status, startedAt: attempt.startedAt?.toISOString() ?? null, finishedAt: attempt.finishedAt?.toISOString() ?? null,
            reason: attempt.reason,
          });
        }
        const outcomes = Array.from(windowsByKey.values()).sort((left, right) =>
          left.from.localeCompare(right.from) || gatewayLogCategories.indexOf(left.category) - gatewayLogCategories.indexOf(right.category));
        const active = row.id === activeId || (row.leaseUntil !== null && row.leaseUntil > now) || outcomes.some(window => window.status === 'running');
        const status = row.status === 'SUCCESS' ? 'success' : row.status === 'FAILED' ? 'failed' : active ? 'running' : 'interrupted';
        return {
          id: row.id, trigger: row.trigger === 'manual' || row.trigger === 'scheduled' ? row.trigger : null, status,
          startedAt: row.started_at.toISOString(), finishedAt: row.completed_at?.toISOString() ?? null,
          message: row.message, windows: outcomes,
          deliveries: deliveries.filter(delivery => delivery.runId === row.id).map(({ channel, status, failure }) =>
            ({ channel, status, failure }) as GatewayNotificationDeliveryStatus),
        };
      }),
      nextCursor: rows.length > pageSize ? shown.at(-1)?.id ?? null : null,
    };
  });
}
