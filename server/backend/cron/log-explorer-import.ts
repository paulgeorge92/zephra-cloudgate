import type { GatewayLogExplorerState, GatewayLogExplorerWindow } from '@prisma/client';
import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  ExplorerError, explorerIso, explorerTimestamp, nanosecondsPerMs, verifiedExplorerSlices,
  type ExplorerDataset, type ExplorerInterval, type LogExplorerClient,
} from '../cloudflare/log-explorer';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import { gatewayLogTableNames, networkSessionTable } from '../logs/gateway-log-retention';
import type { GatewayNotificationService } from '../notifications/gateway-notification.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { PrismaService } from '../prisma.service';
import { logServerError } from '../shared/server-logging';
import { gatewayImportCategories, type GatewayImportCategory, type GatewayLogRun } from '../shared/types';
import { cronJobDefinitions } from './cron.jobs';
import { saveGatewayLogCheckpoint } from './gateway-log-storage';
import { latestLogImportAt, nextLogImportAt } from './log-import-schedule';
import { mapExplorerRecords } from '../cloudflare/log-explorer-records';
import { acquireExplorerLease, dayMs, explorerWindowKey, hourMs, renewExplorerLease, saveExplorerSlice } from './log-explorer-storage';
import { Prisma } from '@prisma/client';
import { dirtyAnalyticsDates } from '../analytics/analytics-dirty';
import { explorerLookbackMs } from './log-explorer-range';

const maxDailyWindows = 7;
const maxQueriesPerWindow = 2500;
const labels = { dns: 'DNS', network: 'Network', http: 'HTTP', sessions: 'Network sessions' };
const job = cronJobDefinitions.cloudflare24HrLogs.name;
type Kind = 'scheduled' | 'manual' | 'replay';
type ImportRange = { startMs: bigint; endMs: bigint; recover?: boolean };
class ImportCancelled extends Error {}
type Run = {
  state: GatewayLogExplorerState;
  id: string;
  cutoff: bigint;
  schedule: string;
  trigger: 'manual' | 'scheduled';
  startedAt: Date;
  problems: string[];
  notes: string[];
  inserted: Record<GatewayImportCategory, number>;
  duplicates: number;
  fetched: number;
  completed: number;
  minEvent?: bigint;
  maxEvent?: bigint;
  heartbeatAt: number;
  remote?: LogExplorerClient['metrics'];
  range?: ImportRange;
  completedRangeWindows?: Set<string>;
  signal?: AbortSignal;
};

export class GatewayExplorerImport {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudflare: CloudflareService,
    private readonly notifications: NotificationsService,
    private readonly email?: GatewayNotificationService,
  ) {}

  async activeRun(): Promise<GatewayLogRun | null> {
    const accountId = await this.account();
    if (!accountId) return null;
    const state = await this.prisma.gatewayLogExplorerState.findUnique({ where: { accountId },
      select: { leaseToken: true, leaseUntilMs: true } });
    if (!state?.leaseToken || !state.leaseUntilMs || state.leaseUntilMs <= BigInt(Date.now())) return null;
    const history = await this.prisma.logImportHistory.findUnique({ where: { id: state.leaseToken },
      select: { status: true, trigger: true, started_at: true } });
    if (!history || !['STARTED', 'CANCELLING'].includes(history.status) || !['manual', 'scheduled'].includes(history.trigger ?? '')) return null;
    const progress = await this.progress(state.leaseToken);
    return { id: state.leaseToken, trigger: history.trigger as GatewayLogRun['trigger'],
      startedAt: history.started_at.toISOString(), status: history.status === 'CANCELLING' ? 'cancelling' : 'running',
      ...(progress ? { progress } : {}) };
  }

  async latestRun(): Promise<GatewayLogRun | null> {
    const active = await this.activeRun();
    if (active) return active;
    const accountId = await this.account();
    if (!accountId) return null;
    const history = await this.prisma.logImportHistory.findFirst({
      where: { accountId, job_name: job, status: { in: ['SUCCESS', 'PARTIAL', 'FAILED', 'CANCELLED', 'CANCELLING'] },
        started_at: { gte: new Date(Date.now() - 7 * 86_400_000) } },
      orderBy: { started_at: 'desc' },
      select: { id: true, trigger: true, started_at: true, status: true, message: true },
    });
    if (!history || !['manual', 'scheduled'].includes(history.trigger ?? '')) return null;
    const progress = await this.progress(history.id);
    return { id: history.id, trigger: history.trigger as GatewayLogRun['trigger'],
      startedAt: history.started_at.toISOString(),
      ...(history.status === 'CANCELLING' ? { status: 'cancelling' as const } : {
        status: history.status.toLowerCase() as 'success' | 'partial' | 'failed' | 'cancelled',
        message: history.message ?? 'The Log Explorer import finished.',
      }), ...(progress ? { progress } : {}) };
  }

  async requestCancel(runId: string): Promise<GatewayLogRun> {
    if (!/^[\w-]{1,128}$/.test(runId)) throw new BadRequestException('Invalid log import ID.');
    const accountId = await this.account();
    if (!accountId) throw new ConflictException('No configured Cloudflare account is available.');
    const accepted = await this.prisma.$transaction(async tx => {
      const state = await tx.gatewayLogExplorerState.findUnique({ where: { accountId },
        select: { leaseToken: true, leaseUntilMs: true } });
      if (state?.leaseToken !== runId || !state.leaseUntilMs || state.leaseUntilMs <= BigInt(Date.now())) {
        throw new ConflictException('This log import is no longer running. Refresh its status.');
      }
      const updated = await tx.logImportHistory.updateMany({
        where: { id: runId, accountId, job_name: job, status: 'STARTED' }, data: { status: 'CANCELLING' },
      });
      const history = await tx.logImportHistory.findFirst({
        where: { id: runId, accountId, job_name: job, status: 'CANCELLING' },
        select: { started_at: true, trigger: true },
      });
      if (!updated.count && !history) throw new ConflictException('This log import has already finished. Refresh its status.');
      return history!;
    });
    const run = await this.activeRun() ?? await this.latestRun();
    if (!run || run.id !== runId) return { id: runId, trigger: accepted.trigger === 'scheduled' ? 'scheduled' : 'manual',
      startedAt: accepted.started_at.toISOString(), status: 'cancelling' };
    return run;
  }

  private async cancellationRequested(runId: string) {
    const history = await this.prisma.logImportHistory.findUnique({ where: { id: runId }, select: { status: true } });
    return history?.status === 'CANCELLING';
  }

  private async checkCancellation(run: Run) {
    if (run.signal?.aborted) {
      if (await this.cancellationRequested(run.id)) throw new ImportCancelled();
      throw new ExplorerError('The Log Explorer import was interrupted.', 'transient');
    }
    if (await this.cancellationRequested(run.id)) throw new ImportCancelled();
  }

  private async finishCancelled(accountId: string, runId: string) {
    const message = 'Cancelled by an administrator. Already saved log records and completed import windows were kept.';
    const finishedAt = new Date();
    await this.prisma.$transaction(async tx => {
      await tx.gatewayLogExplorerWindow.updateMany({ where: { accountId, runId,
        status: { in: ['QUEUED', 'RUNNING', 'PENDING_RETRY'] } },
      data: { status: 'CANCELLED', lastError: message, finishedAt } });
      await tx.gatewayLogImportAttempt.updateMany({ where: { runId,
        status: { in: ['QUEUED', 'RUNNING', 'PENDING_RETRY'] } },
      data: { status: 'CANCELLED', phase: 'CANCELLED', reason: message, finishedAt, lastActivityAt: finishedAt } });
      await tx.logImportHistory.updateMany({ where: { id: runId, accountId, status: 'CANCELLING' },
        data: { status: 'CANCELLED', message, completed_at: finishedAt, leaseUntil: null } });
    });
    return { status: 'cancelled' as const, message };
  }

  private async progress(runId: string) {
    const windows = await this.prisma.gatewayLogImportAttempt.groupBy({
      by: ['status'], where: { runId }, _count: { _all: true },
      _sum: { sourceCountEnd: true, storedCount: true },
    });
    if (!windows.length) return undefined;
    const count = (status: string) => windows.find(row => row.status === status)?._count._all ?? 0;
    return { total: windows.reduce((sum, row) => sum + row._count._all, 0),
      completed: count('SUCCESS'), pending: count('QUEUED') + count('RUNNING'),
      failed: count('PENDING_RETRY'), gaps: count('GAP'),
      sourceRecords: (windows.find(row => row.status === 'SUCCESS')?._sum.sourceCountEnd ?? 0n).toString(),
      storedRecords: (windows.find(row => row.status === 'SUCCESS')?._sum.storedCount ?? 0n).toString() };
  }

  async recoveryDue(schedule: string, now = new Date()) {
    const slot = latestLogImportAt(schedule, now);
    const accountId = await this.account();
    if (!slot || !accountId) return null;
    const stale = await this.prisma.logImportHistory.findMany({ where: { accountId, job_name: job, status: 'CANCELLING' },
      select: { id: true } });
    for (const run of stale) {
      const lease = await this.prisma.gatewayLogExplorerState.findUnique({ where: { accountId },
        select: { leaseToken: true, leaseUntilMs: true } });
      if (lease?.leaseToken === run.id && lease.leaseUntilMs && lease.leaseUntilMs > BigInt(now.getTime())) continue;
      await this.finishCancelled(accountId, run.id);
    }
    const until = BigInt(slot.getTime());
    const state = await this.prisma.gatewayLogExplorerState.findUnique({ where: { accountId } });
    if (!state) return { slot, waitMs: 0 };
    const ranges = await this.prisma.logImportHistory.findMany({
      where: { accountId, job_name: job, rangeStartMs: { not: null }, rangeEndMs: { not: null },
        status: { in: ['STARTED', 'PARTIAL', 'FAILED'] } }, orderBy: { started_at: 'asc' },
    });
    for (const range of ranges) {
      if (range.rangeStartMs == null || range.rangeEndMs == null) continue;
      const completed = await this.prisma.gatewayLogExplorerWindow.count({
        where: { accountId, kind: 'manual', endMs: { gt: range.rangeStartMs, lte: range.rangeEndMs },
          status: { in: ['SUCCESS', 'GAP'] } },
      });
      const expected = Number((range.rangeEndMs - range.rangeStartMs + dayMs - 1n) / dayMs) * gatewayImportCategories.length;
      if (completed < expected) return { slot, waitMs: Math.max(0, Number(state.leaseUntilMs ?? 0n) - now.getTime()),
        range: { startMs: range.rangeStartMs, endMs: range.rangeEndMs, recover: true } };
    }
    const windows = await this.prisma.gatewayLogExplorerWindow.groupBy({
      by: ['category'], where: { accountId, kind: 'scheduled', endMs: until, status: { in: ['SUCCESS', 'GAP'] } },
    });
    const failedSupplement = await this.prisma.gatewayLogExplorerWindow.findFirst({
      where: { accountId, kind: { in: ['manual', 'replay'] }, status: { in: ['RUNNING', 'PENDING_RETRY'] } }, select: { endMs: true },
    });
    const nextSlot = nextLogImportAt(schedule, slot);
    const cancelledSlot = await this.prisma.logImportHistory.findFirst({ where: { accountId, job_name: job,
      trigger: 'scheduled', status: 'CANCELLED', started_at: { gte: slot, ...(nextSlot ? { lt: nextSlot } : {}) } },
      select: { id: true } });
    if (cancelledSlot && !failedSupplement) return null;
    if (windows.length === gatewayImportCategories.length && !failedSupplement) return null;
    return { slot, waitMs: Math.max(0, Number(state.leaseUntilMs ?? 0n) - now.getTime()) };
  }

  private async account() {
    const account = (await this.cloudflare.getConfiguredAccountId()).trim().toLowerCase();
    return /^[a-f0-9]{32}$/.test(account) ? account : null;
  }

  async run(cutoff: Date, schedule: string, trigger: Run['trigger'], runId: string, signal?: AbortSignal,
    range?: ImportRange) {
    const startedAt = new Date();
    const accountId = await this.account();
    if (!accountId) return { status: 'failed' as const, message: 'Configure a Cloudflare account before fetching logs.' };
    const slot = trigger === 'scheduled' ? cutoff : latestLogImportAt(schedule, cutoff) ?? cutoff;
    const state = await this.acquire(accountId, runId, schedule, slot);
    if (!state) return { status: 'partial' as const, message: 'A Log Explorer import is already running for this account.' };
    const run: Run = {
      state, id: runId, cutoff: BigInt(cutoff.getTime()), schedule, trigger, startedAt, problems: [], notes: [],
      inserted: { dns: 0, network: 0, http: 0, sessions: 0 }, duplicates: 0, fetched: 0, completed: 0, heartbeatAt: 0, range, signal,
    };
    try {
      await this.prisma.logImportHistory.create({ data: {
        id: runId, accountId, trigger, job_name: job, started_at: startedAt,
        status: 'STARTED', leaseUntil: new Date(Number(state.leaseUntilMs)),
        rangeStartMs: range?.startMs, rangeEndMs: range?.endMs,
      } });
      if (range) {
        try {
          await this.queueRange(run);
          if (range.recover) {
            const completed = await this.prisma.gatewayLogExplorerWindow.findMany({ where: {
              accountId, runId, kind: 'manual', status: { in: ['SUCCESS', 'GAP'] },
              endMs: { gt: range.startMs, lte: range.endMs },
            }, select: { category: true, startMs: true, endMs: true } });
            run.completedRangeWindows = new Set(completed.map(window =>
              rangeWindowKey(window.category, window.startMs, window.endMs)));
          }
        } catch (error) {
          if (error instanceof ImportCancelled || await this.cancellationRequested(run.id)) {
            return await this.finishCancelled(accountId, run.id);
          }
          run.problems.push('The selected range could not be fully queued. It will be retried: ' + safeProblem(error));
          logServerError('GatewayExplorerImport.queueRange', error, { stage: 'queue selected range' });
          return await this.finish(run);
        }
      }
      try {
        const client = await this.cloudflare.createLogExplorerClient(signal);
        if (client.accountId !== accountId) throw new ExplorerError('The configured log account changed.', 'configuration');
        run.remote = client.metrics;
        const datasets = new Map<GatewayImportCategory, ExplorerDataset>();
        for (const category of gatewayImportCategories) {
          if (signal?.aborted) {
            run.problems.push('CloudGate stopped before all datasets could finish.');
            break;
          }
          try {
            await this.heartbeat(run);
            const dataset = await client.dataset(category);
            if (dataset.unavailable.length) run.notes.push(labels[category] + ' fields unavailable: ' + dataset.unavailable.join(', ') + '.');
            datasets.set(category, dataset);
          } catch (error) {
            if (error instanceof ImportCancelled || await this.cancellationRequested(run.id)) break;
            run.problems.push(labels[category] + ': ' + safeProblem(error));
            logServerError('GatewayExplorerImport.importDataset', error, { provider: 'Cloudflare', stage: category });
          }
        }
        if (run.range) await this.precountRange(client, datasets, run);
        if (run.range) {
          // A selected range is counted in full first, then completed one IST day at a time.
          rangeDays: for (let start = run.range.startMs; start < run.range.endMs; start += dayMs) {
            if (signal?.aborted) break;
            const end = start + dayMs < run.range.endMs ? start + dayMs : run.range.endMs;
            for (const category of gatewayImportCategories) {
              if (signal?.aborted) break;
              const dataset = datasets.get(category);
              if (!dataset || run.completedRangeWindows?.has(rangeWindowKey(category, start, end))) continue;
              try {
                await this.checkCancellation(run);
                await this.importWindow(client, dataset, run, 'manual', start, end, !run.range.recover);
              } catch (error) {
                if (error instanceof ImportCancelled || await this.cancellationRequested(run.id)) break rangeDays;
                run.problems.push(labels[category] + ' ' + isoMs(start) + ': ' + safeProblem(error));
              }
            }
          }
        } else {
          for (const category of gatewayImportCategories) {
            if (signal?.aborted) break;
            const dataset = datasets.get(category);
            if (!dataset) continue;
            try {
              await this.importDataset(client, dataset, run, BigInt(slot.getTime()));
            } catch (error) {
              if (error instanceof ImportCancelled || await this.cancellationRequested(run.id)) break;
              run.problems.push(labels[category] + ': ' + safeProblem(error));
              logServerError('GatewayExplorerImport.importDataset', error, { provider: 'Cloudflare', stage: category });
            }
          }
        }
      } catch (error) {
        if (!(error instanceof ImportCancelled) && !await this.cancellationRequested(run.id)) {
          run.problems.push(safeProblem(error));
          logServerError('GatewayExplorerImport.run', error, { provider: 'Cloudflare' });
        }
      }
      return await this.finish(run);
    } finally {
      await this.prisma.gatewayLogExplorerState.updateMany({
        where: { accountId, leaseToken: runId }, data: { leaseToken: null, leaseUntilMs: null },
      });
    }
  }

  private async acquire(accountId: string, runId: string, schedule: string, slot: Date) {
    const existing = await this.prisma.gatewayLogExplorerState.findUnique({ where: { accountId } });
    if (existing) return acquireExplorerLease(this.prisma, accountId, runId, existing.cutoverMs, existing.firstSlotMs);
    const lastLegacy = await Promise.all(Object.values(gatewayLogTableNames).map(table => this.prisma.$queryRaw<{ eventTimeMs: bigint }[]>`
      SELECT "eventTimeMs" FROM ${Prisma.raw('"' + table + '"')} WHERE "sourceAccountId" = ${accountId}
        AND "eventTimeMs" IS NOT NULL AND "logSource" IS NULL
      ORDER BY "eventTimeMs" DESC, "id" DESC LIMIT 1
    `));
    const checkpoints = await this.prisma.gatewayLogCheckpoint.findMany({ where: { accountId } });
    const cutoff = BigInt(slot.getTime());
    const candidates = [...lastLegacy.flatMap(rows => rows.map(row => row.eventTimeMs + 1n)),
      ...checkpoints.map(row => BigInt(row.windowEnd.getTime()))];
    const cutoverMs = candidates.reduce((max, time) => time > max ? time : max, candidates.length ? 0n : cutoff - dayMs);
    const next = nextLogImportAt(schedule, new Date(Number(cutoverMs)));
    const firstSlot = next && next < slot ? BigInt(next.getTime()) : cutoff;
    return acquireExplorerLease(this.prisma, accountId, runId, cutoverMs, firstSlot);
  }

  private async heartbeat(run: Run) {
    await this.checkCancellation(run);
    const now = Date.now();
    if (run.heartbeatAt + 25_000 > now) return;
    await this.prisma.$transaction(tx => renewExplorerLease(tx, run.state.accountId, run.id));
    run.heartbeatAt = now;
  }

  private async queueRange(run: Run) {
    const range = run.range!;
    for (let start = range.startMs; start < range.endMs; start += dayMs) {
      await this.checkCancellation(run);
      const end = start + dayMs < range.endMs ? start + dayMs : range.endMs;
      await this.prisma.$transaction(async tx => {
        await renewExplorerLease(tx, run.state.accountId, run.id);
        for (const category of gatewayImportCategories) {
          const key = { accountId_category_kind_endMs: { accountId: run.state.accountId, category, kind: 'manual', endMs: end } };
          const saved = await tx.gatewayLogExplorerWindow.findUnique({ where: key });
          const sameWindow = saved?.startMs === start;
          const inherited = range.recover && sameWindow && (saved?.status === 'SUCCESS' || saved?.status === 'GAP') ? saved : null;
          if (saved?.status === 'RUNNING' && saved.runId !== run.id) {
            await this.recordAttempt(tx, saved, 'INTERRUPTED', 'The import stopped before this range was complete.');
          }
          if (saved && ((range.recover && sameWindow) || (!range.recover && (saved.status === 'SUCCESS' || saved.status === 'GAP')))) {
            await tx.gatewayLogExplorerWindow.update({ where: key, data: { runId: run.id } });
          } else {
            await tx.gatewayLogExplorerWindow.upsert({ where: key,
              create: { accountId: run.state.accountId, category, kind: 'manual', startMs: start, endMs: end,
                availableFromMs: start, cursorAt: explorerIso(start * nanosecondsPerMs), status: 'QUEUED',
                runId: run.id, startedAt: run.startedAt },
              update: { startMs: start, runId: run.id, status: 'QUEUED', startedAt: run.startedAt,
                finishedAt: null, lastError: null, sourceCountStart: null, sourceCountEnd: null,
                storedCount: null, verifiedAt: null },
            });
          }
          await tx.gatewayLogImportAttempt.upsert({
            where: { runId_category_windowStart: { runId: run.id, category, windowStart: new Date(Number(start)) } },
            create: { runId: run.id, category, windowStart: new Date(Number(start)), windowEnd: new Date(Number(end)),
              attempts: inherited?.attempts ?? 0, status: inherited?.status ?? 'QUEUED',
              phase: inherited ? inherited.status === 'SUCCESS' ? 'COMPLETE' : 'COVERAGE_GAP' : 'QUEUED',
              cursorAt: inherited?.cursorAt ?? explorerIso(start * nanosecondsPerMs),
              sourceCountStart: inherited?.sourceCountStart, sourceCountEnd: inherited?.sourceCountEnd,
              storedCount: inherited?.storedCount, finishedAt: inherited?.finishedAt,
              reason: inherited?.lastError, lastActivityAt: inherited?.finishedAt ?? run.startedAt },
            update: { status: inherited?.status ?? 'QUEUED',
              phase: inherited ? inherited.status === 'SUCCESS' ? 'COMPLETE' : 'COVERAGE_GAP' : 'QUEUED',
              reason: inherited?.lastError ?? null,
              ...(inherited ? { sourceCountStart: inherited.sourceCountStart, sourceCountEnd: inherited.sourceCountEnd,
                storedCount: inherited.storedCount, finishedAt: inherited.finishedAt } : {}) },
          });
        }
      }, { maxWait: 10_000, timeout: 15_000 });
    }
  }

  private async precountRange(client: LogExplorerClient, datasets: Map<GatewayImportCategory, ExplorerDataset>, run: Run) {
    const range = run.range!;
    for (const category of gatewayImportCategories) {
      const dataset = datasets.get(category);
      for (let start = range.startMs; start < range.endMs; start += dayMs) {
        await this.checkCancellation(run);
        const end = start + dayMs < range.endMs ? start + dayMs : range.endMs;
        if (run.completedRangeWindows?.has(rangeWindowKey(category, start, end))) continue;
        const where = { runId_category_windowStart: { runId: run.id, category, windowStart: new Date(Number(start)) } };
        if (!dataset) {
          await this.prisma.gatewayLogImportAttempt.update({ where,
            data: { phase: 'COUNT_UNAVAILABLE', reason: 'Cloudflare dataset discovery failed.', lastActivityAt: new Date() } });
          continue;
        }
        const floor = ceilSecond(maximum(start, BigInt(dataset.createdAtMs), upstreamHorizon(run.startedAt)));
        if (floor >= end) {
          await this.prisma.gatewayLogImportAttempt.update({ where,
            data: { phase: 'UNAVAILABLE', reason: 'No configured Cloudflare history is available for this day.', lastActivityAt: new Date() } });
          continue;
        }
        await this.prisma.gatewayLogImportAttempt.update({ where, data: { phase: 'COUNTING', lastActivityAt: new Date() } });
        try {
          const count = await this.countInterval(client, dataset, run,
            { from: floor * nanosecondsPerMs, to: end * nanosecondsPerMs }, { requests: 0 });
          await this.prisma.gatewayLogImportAttempt.update({ where, data: {
            sourceCountStart: BigInt(count), phase: floor > start ? 'PARTIAL_COVERAGE' : 'COUNTED',
            reason: floor > start ? 'Cloudflare history begins after this day starts.' : null,
            lastActivityAt: new Date(),
          } });
        } catch (error) {
          if (error instanceof ImportCancelled) throw error;
          await this.prisma.gatewayLogImportAttempt.update({ where,
            data: { phase: 'COUNT_RETRY', reason: safeProblem(error), lastActivityAt: new Date() } });
        }
      }
    }
  }

  private async importDataset(client: LogExplorerClient, dataset: ExplorerDataset, run: Run, target: bigint) {
    const { category } = dataset;
    const { accountId, firstSlotMs } = run.state;
    const prior = await this.prisma.gatewayLogExplorerWindow.findFirst({
      where: { accountId, category, kind: 'scheduled' }, orderBy: { endMs: 'desc' },
    });
    // Finish a previously started scheduled window before computing another cutoff.
    let next = prior ? prior.status === 'SUCCESS' || prior.status === 'GAP'
      ? this.nextSlot(run, prior.endMs) : prior.endMs : firstSlotMs;
    const horizon = upstreamHorizon(run.startedAt);
    const old = latestLogImportAt(run.schedule, new Date(Number(horizon)));
    if (old && next < BigInt(old.getTime()) && (!prior || next !== prior.endMs)) {
      const gapEnd = BigInt(old.getTime());
      await this.importWindow(client, dataset, run, 'scheduled', next - dayMs, gapEnd);
      next = this.nextSlot(run, gapEnd);
    }

    for (let slots = 0; next <= target && slots < maxDailyWindows; slots += 1) {
      const start = next - dayMs;
      await this.importWindow(client, dataset, run, 'scheduled', start, next);
      next = this.nextSlot(run, next);
    }
    if (next <= target) run.problems.push(labels[category] + ' catch-up will continue with the next import.');
    const pendingManual = await this.prisma.gatewayLogExplorerWindow.findFirst({
      where: { accountId, category, kind: 'manual', status: { in: ['RUNNING', 'PENDING_RETRY'] } }, orderBy: { endMs: 'asc' },
    });
    if (pendingManual) await this.importWindow(client, dataset, run, 'manual', pendingManual.startMs, pendingManual.endMs,
      pendingManual.availableFromMs < run.state.cutoverMs);
    if (run.trigger === 'manual' && run.cutoff !== target && run.cutoff !== pendingManual?.endMs) {
      await this.importWindow(client, dataset, run, 'manual', run.cutoff - dayMs, run.cutoff);
    }

    // Replay the end of the previous day after its primary import, including retries of an earlier replay.
    const replayEnd = target - dayMs;
    const earlierReplay = await this.prisma.gatewayLogExplorerWindow.findFirst({
      where: { accountId, category, kind: 'replay', status: { in: ['RUNNING', 'PENDING_RETRY'] } },
      orderBy: { endMs: 'asc' },
    });
    if (earlierReplay) await this.importWindow(client, dataset, run, 'replay', earlierReplay.startMs, earlierReplay.endMs);
    const overlap = replayHours();
    if (overlap && replayEnd > firstSlotMs - dayMs && next > target && replayEnd > horizon) {
      await this.importWindow(client, dataset, run, 'replay', replayEnd - overlap, replayEnd);
    }
  }

  private nextSlot(run: Run, ms: bigint) {
    const next = nextLogImportAt(run.schedule, new Date(Number(ms)));
    return next ? BigInt(next.getTime()) : run.cutoff + dayMs;
  }

  private async importWindow(
    client: LogExplorerClient, dataset: ExplorerDataset, run: Run, kind: Kind, startMs: bigint, endMs: bigint,
    refresh = false,
  ) {
    const { accountId, cutoverMs } = run.state;
    const { category } = dataset;
    // Compare against whole seconds, keeping the first full second of upstream coverage.
    const upstreamFloor = ceilSecond(maximum(startMs, BigInt(dataset.createdAtMs), upstreamHorizon(run.startedAt)));
    const writeFrom = category === 'sessions' || refresh || (kind === 'manual' && !!run.range)
      ? upstreamFloor : maximum(upstreamFloor, cutoverMs);
    const availableFromMs = writeFrom < endMs ? writeFrom : endMs;
    const key = { accountId_category_kind_endMs: { accountId, category, kind, endMs } };
    const window = await this.prisma.$transaction(async tx => {
      await renewExplorerLease(tx, accountId, run.id);
      const saved = await tx.gatewayLogExplorerWindow.findUnique({ where: key });
      if (!refresh && (saved?.status === 'SUCCESS' || saved?.status === 'GAP')) return null;
      const startedAt = new Date();
      const remoteStart = upstreamFloor > endMs ? endMs : upstreamFloor;
      // A requested date-range refresh must recheck every slice, including slices
      // completed before a previous attempt was interrupted. Recovery without an
      // explicit range still resumes from the durable cursor.
      const savedCursor = refresh ? 0n : explorerTimestamp(saved?.cursorAt) ?? 0n;
      const cursorAt = explorerIso(maximum(remoteStart * nanosecondsPerMs, savedCursor));
      const work = { runId: run.id, startedAt, availableFromMs, cursorAt, status: 'RUNNING', finishedAt: null };
      if (saved && saved.runId !== run.id && saved.status === 'RUNNING') {
        await this.recordAttempt(tx, saved, 'INTERRUPTED', 'The import stopped before this range was complete.');
      }
      return tx.gatewayLogExplorerWindow.upsert({ where: key,
        create: { accountId, category, kind, endMs, startMs, ...work },
        update: { ...work, startMs, attempts: { increment: 1 } },
      });
    });
    if (!window) return;
    const attemptKey = { runId_category_windowStart: { runId: run.id, category, windowStart: new Date(Number(startMs)) } };
    await this.prisma.gatewayLogImportAttempt.upsert({ where: attemptKey,
      create: { runId: run.id, category, windowStart: new Date(Number(startMs)), windowEnd: new Date(Number(endMs)),
        attempts: window.attempts, status: 'RUNNING', phase: 'COUNTING', cursorAt: window.cursorAt,
        startedAt: window.startedAt, lastActivityAt: new Date() },
      update: { attempts: window.attempts, status: 'RUNNING', phase: 'COUNTING', cursorAt: window.cursorAt,
        startedAt: window.startedAt, finishedAt: null, reason: null, lastActivityAt: new Date() },
    });

    const end = endMs * nanosecondsPerMs;
    const cursor = explorerTimestamp(window.cursorAt);
    if (cursor === null) throw new Error('The stored Log Explorer cursor is invalid.');
    const validate = { requests: 0 };
    const verifyRange = kind === 'manual' && !!run.range;
    try {
      const sourceInterval = { from: availableFromMs * nanosecondsPerMs, to: end };
      const sourceCountStart = verifyRange ? await this.countInterval(client, dataset, run, sourceInterval, validate) : null;
      if (sourceCountStart !== null) await this.prisma.$transaction(async tx => {
        await tx.gatewayLogExplorerWindow.update({ where: explorerWindowKey(window),
          data: { sourceCountStart: BigInt(sourceCountStart) } });
        await tx.gatewayLogImportAttempt.update({ where: attemptKey,
          data: { sourceCountStart: BigInt(sourceCountStart), phase: 'FETCHING', lastActivityAt: new Date() } });
      });
      for (let from = sourceCountStart === 0 ? end : cursor; from < end;) {
        const to = from + hourMs * nanosecondsPerMs < end ? from + hourMs * nanosecondsPerMs : end;
        await this.fetchSlice(client, dataset, run, window, { from, to }, validate);
        from = to;
      }
      if (verifyRange) {
        await this.prisma.gatewayLogImportAttempt.update({ where: attemptKey,
          data: { phase: 'VERIFYING', lastActivityAt: new Date() } });
        const sourceCountEnd = await this.countInterval(client, dataset, run, sourceInterval, validate);
        const storedCount = await this.storedCount(window, availableFromMs);
        await this.prisma.$transaction(async tx => {
          const reset = sourceCountStart !== sourceCountEnd || storedCount !== BigInt(sourceCountEnd)
            ? { cursorAt: explorerIso(sourceInterval.from) } : {};
          await tx.gatewayLogExplorerWindow.update({ where: explorerWindowKey(window), data: {
            sourceCountEnd: BigInt(sourceCountEnd), storedCount, verifiedAt: new Date(), ...reset,
          } });
          await tx.gatewayLogImportAttempt.update({ where: attemptKey, data: {
            sourceCountEnd: BigInt(sourceCountEnd), storedCount, lastActivityAt: new Date(), ...reset,
          } });
        });
        if (sourceCountStart !== sourceCountEnd || storedCount !== BigInt(sourceCountEnd)) {
          throw new ExplorerError('Source counts changed or stored records differ from Cloudflare. The day will be rechecked.', 'incomplete');
        }
      }
      let gap: string | null = null;
      if (kind !== 'replay' && availableFromMs > window.startMs) {
        const legacyThrough = category === 'sessions' ? window.startMs :
          await this.legacyCoverage(accountId, category, window.startMs, availableFromMs);
        if (legacyThrough < availableFromMs) {
          gap = 'Unverified coverage from ' + isoMs(legacyThrough) + ' through ' + isoMs(availableFromMs) +
            ' (exclusive). Check Cloudflare dataset activation, recovery retention, and the legacy cutover.';
          run.problems.push(labels[category] + ': ' + gap);
        }
      }
      await this.closeWindow(window, gap ? 'GAP' : 'SUCCESS', gap);
      if (availableFromMs < endMs || !gap) run.completed += 1;
    } catch (error) {
      if (error instanceof ImportCancelled || await this.cancellationRequested(run.id)) throw new ImportCancelled();
      const reason = 'Incomplete range ' + isoMs(window.startMs) + ' through ' + isoMs(endMs) + '. ' + safeProblem(error);
      await this.closeWindow(window, 'PENDING_RETRY', reason);
      throw new ExplorerError(reason, 'incomplete', undefined, undefined, { cause: error });
    }
  }

  private async countInterval(client: LogExplorerClient, dataset: ExplorerDataset, run: Run,
    interval: ExplorerInterval, budget: { requests: number }): Promise<number> {
    if (interval.from >= interval.to) return 0;
    await this.heartbeat(run);
    if (++budget.requests > maxQueriesPerWindow) throw new ExplorerError('The query budget was reached. The next import will resume this window.', 'incomplete');
    try {
      return await client.count(dataset, interval);
    } catch (error) {
      if (!(error instanceof ExplorerError) || error.kind !== 'narrow') throw error;
      const middle = ((interval.from + interval.to) / 2n / 1_000_000_000n) * 1_000_000_000n;
      if (middle <= interval.from || middle >= interval.to) throw error;
      return await this.countInterval(client, dataset, run, { from: interval.from, to: middle }, budget) +
        await this.countInterval(client, dataset, run, { from: middle, to: interval.to }, budget);
    }
  }

  private async storedCount(window: GatewayLogExplorerWindow, fromMs: bigint) {
    const table = window.category === 'sessions' ? networkSessionTable : gatewayLogTableNames[window.category as Exclude<GatewayImportCategory, 'sessions'>];
    const source = window.category === 'sessions' ? Prisma.empty : Prisma.sql`AND "logSource" = 'log_explorer'`;
    const rows = await this.prisma.$queryRaw<{ total: bigint }[]>`
      SELECT COUNT(*) AS total FROM ${Prisma.raw('"' + table + '"')}
      WHERE "sourceAccountId" = ${window.accountId} AND "eventTimeMs" >= ${fromMs}
        AND "eventTimeMs" < ${window.endMs} ${source}
    `;
    return rows[0]?.total ?? 0n;
  }

  private async legacyCoverage(accountId: string, category: GatewayImportCategory, start: bigint, end: bigint) {
    const legacy = await this.prisma.gatewayLogImportWindow.findMany({
      where: { accountId, category, status: 'SUCCESS', windowStart: { lt: new Date(Number(end)) }, windowEnd: { gt: new Date(Number(start)) } },
      orderBy: { windowStart: 'asc' },
    });
    let through = start;
    for (const window of legacy) {
      if (BigInt(window.windowStart.getTime()) > through) break;
      through = maximum(through, BigInt(window.windowEnd.getTime()));
    }
    return through;
  }

  private async fetchSlice(client: LogExplorerClient, dataset: ExplorerDataset, run: Run, window: GatewayLogExplorerWindow,
    interval: ExplorerInterval, budget: { requests: number }) {
    const beforeQuery = async () => {
      await this.heartbeat(run);
      if ((budget.requests += 2) > maxQueriesPerWindow) {
        throw new ExplorerError('The query budget was reached. The next import will resume this window.', 'incomplete');
      }
    };
    for await (const slice of verifiedExplorerSlices(client, dataset, interval, beforeQuery)) {
      const records = mapExplorerRecords(dataset, window.accountId, slice.interval, slice.rows);
      const result = await saveExplorerSlice(this.prisma, window, slice.interval.to, records, window.availableFromMs);
      run.inserted[dataset.category] += result.inserted;
      run.duplicates += result.duplicates;
      run.fetched += records.length;
      for (const { eventTimeMs } of records) {
        if (run.minEvent === undefined || eventTimeMs < run.minEvent) run.minEvent = eventTimeMs;
        if (run.maxEvent === undefined || eventTimeMs > run.maxEvent) run.maxEvent = eventTimeMs;
      }
    }
  }

  private async closeWindow(window: GatewayLogExplorerWindow, status: 'SUCCESS' | 'GAP' | 'PENDING_RETRY', reason: string | null) {
    await this.prisma.$transaction(async tx => {
      await renewExplorerLease(tx, window.accountId, window.runId);
      const finishedAt = new Date();
      await tx.gatewayLogExplorerWindow.update({ where: explorerWindowKey(window), data: { status, lastError: reason, finishedAt } });
      if (status === 'SUCCESS' || status === 'GAP') {
        const times: bigint[] = [];
        for (let at = window.startMs; at < window.endMs; at += dayMs) times.push(at);
        if (window.endMs > window.startMs) times.push(window.endMs - 1n);
        await dirtyAnalyticsDates(tx, window.accountId, times);
      }
      if (window.kind === 'replay') return;
      await this.recordAttempt(tx, window, status, reason, finishedAt);
      if (status === 'SUCCESS' && window.kind === 'scheduled') {
        await saveGatewayLogCheckpoint(tx, window.accountId, window.category as GatewayImportCategory, new Date(Number(window.endMs)), finishedAt);
      }
    });
  }

  private async recordAttempt(tx: Prisma.TransactionClient, window: GatewayLogExplorerWindow, status: string, reason: string | null, finishedAt = new Date()) {
    const windowStart = new Date(Number(window.startMs));
    const { runId, category, attempts, startedAt } = window;
    const outcome = { attempts, startedAt, finishedAt, status, reason,
      phase: status === 'SUCCESS' ? 'COMPLETE' : status === 'GAP' ? 'COVERAGE_GAP'
        : status === 'INTERRUPTED' ? 'INTERRUPTED' : 'RETRY_PENDING',
      lastActivityAt: finishedAt };
    await tx.gatewayLogImportAttempt.upsert({
      where: { runId_category_windowStart: { runId, category, windowStart } },
      create: { runId, category, windowStart, windowEnd: new Date(Number(window.endMs)), ...outcome },
      update: outcome,
    });
  }

  private async finish(run: Run) {
    if (await this.cancellationRequested(run.id)) return this.finishCancelled(run.state.accountId, run.id);
    const { dns, network, http, sessions } = run.inserted;
    const status: 'partial' | 'failed' | 'success' = run.problems.length
      ? run.completed || run.fetched ? 'partial' : 'failed' : 'success';
    const message = ['Fetched ' + run.fetched + ' rows. Saved ' + dns + ' DNS, ' + network + ' Network, ' + http +
      ' HTTP, and ' + sessions + ' Network session records. ' + run.duplicates + ' already stored.',
      'Gateway history cutover: ' + isoMs(run.state.cutoverMs) + '.', ...run.problems, ...run.notes].join(' ');
    const data = { status: status.toUpperCase() as 'PARTIAL' | 'FAILED' | 'SUCCESS', message, completed_at: new Date(), leaseUntil: null };
    const metadata = {
      accountId: run.state.accountId, runId: run.id, trigger: run.trigger, startedAt: run.startedAt, ...data,
      emailSummary: { counts: { dns, network, http, sessions, duplicates: run.duplicates },
        eventRange: run.minEvent !== undefined && run.maxEvent !== undefined
          ? { from: isoMs(run.minEvent), to: isoMs(run.maxEvent) } : null,
        problems: run.problems, notes: run.notes },
    };
    const queued = this.email && await this.email.completeImport(metadata).then(() => true).catch(error => {
      logServerError('GatewayExplorerImport.finish', error, { stage: 'queue import notification' });
      return false;
    });
    if (!queued) await this.prisma.logImportHistory.updateMany({ where: { id: run.id, status: 'STARTED' }, data });
    if (await this.cancellationRequested(run.id)) return this.finishCancelled(run.state.accountId, run.id);
    await this.notifications.create({ title: 'Cloudflare log import ' + status, message, type: 'cron',
      metadata: { job, runId: run.id, cutoff: isoMs(run.cutoff), counts: run.inserted,
        duplicates: run.duplicates, fetched: run.fetched, ...(run.remote ? { cloudflare: run.remote } : {}) } }).catch(error => {
      logServerError('GatewayExplorerImport.finish', error, { stage: 'create import notification' });
    });
    return { status, message };
  }
}

function safeProblem(error: unknown) {
  return error instanceof ExplorerError ? error.message : 'CloudGate could not complete this Log Explorer import.';
}

function maximum(first: bigint, ...other: bigint[]) {
  return other.reduce((max, value) => value > max ? value : max, first);
}

function isoMs(ms: bigint) { return new Date(Number(ms)).toISOString(); }
function rangeWindowKey(category: string, startMs: bigint, endMs: bigint) { return `${category}:${startMs}:${endMs}`; }
function ceilSecond(ms: bigint) { return (ms + 999n) / 1000n * 1000n; }

function upstreamHorizon(now: Date) {
  return BigInt(explorerLookbackMs(now));
}

function replayHours() {
  const hours = Number(process.env.GATEWAY_LOG_EXPLORER_REPLAY_HOURS ?? 1);
  return BigInt(Number.isInteger(hours) && hours >= 0 && hours <= 24 ? hours : 1) * hourMs;
}
