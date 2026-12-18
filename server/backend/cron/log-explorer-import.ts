import type { GatewayLogExplorerState, GatewayLogExplorerWindow } from '@prisma/client';
import {
  ExplorerError, explorerIso, explorerTimestamp, nanosecondsPerMs, verifiedExplorerSlices,
  type ExplorerDataset, type ExplorerInterval, type LogExplorerClient,
} from '../cloudflare/log-explorer';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import { gatewayLogRetentionCutoff, gatewayLogTableNames } from '../logs/gateway-log-retention';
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

const maxDailyWindows = 7;
const maxQueriesPerWindow = 2500;
const defaultUpstreamDays = 30;
const labels = { dns: 'DNS', network: 'Network', http: 'HTTP', sessions: 'Network sessions' };
const job = cronJobDefinitions.cloudflare24HrLogs.name;
type Kind = 'scheduled' | 'manual' | 'replay';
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
    if (history?.status !== 'STARTED' || !['manual', 'scheduled'].includes(history.trigger ?? '')) return null;
    return { id: state.leaseToken, trigger: history.trigger as GatewayLogRun['trigger'],
      startedAt: history.started_at.toISOString(), status: 'running' };
  }

  async latestRun(): Promise<GatewayLogRun | null> {
    const active = await this.activeRun();
    if (active) return active;
    const accountId = await this.account();
    if (!accountId) return null;
    const history = await this.prisma.logImportHistory.findFirst({
      where: { accountId, job_name: job, status: { in: ['SUCCESS', 'PARTIAL', 'FAILED'] },
        started_at: { gte: new Date(Date.now() - 7 * 86_400_000) } },
      orderBy: { started_at: 'desc' },
      select: { id: true, trigger: true, started_at: true, status: true, message: true },
    });
    if (!history || !['manual', 'scheduled'].includes(history.trigger ?? '')) return null;
    return { id: history.id, trigger: history.trigger as GatewayLogRun['trigger'],
      startedAt: history.started_at.toISOString(), status: history.status.toLowerCase() as 'success' | 'partial' | 'failed',
      message: history.message ?? 'The Log Explorer import finished.' };
  }

  async recoveryDue(schedule: string, now = new Date()) {
    const slot = latestLogImportAt(schedule, now);
    const accountId = await this.account();
    if (!slot || !accountId) return null;
    const until = BigInt(slot.getTime());
    const state = await this.prisma.gatewayLogExplorerState.findUnique({ where: { accountId } });
    if (!state) return { slot, waitMs: 0 };
    const windows = await this.prisma.gatewayLogExplorerWindow.groupBy({
      by: ['category'], where: { accountId, kind: 'scheduled', endMs: until, status: { in: ['SUCCESS', 'GAP'] } },
    });
    const failedSupplement = await this.prisma.gatewayLogExplorerWindow.findFirst({
      where: { accountId, kind: { in: ['manual', 'replay'] }, status: { in: ['RUNNING', 'PENDING_RETRY'] } }, select: { endMs: true },
    });
    if (windows.length === gatewayImportCategories.length && !failedSupplement) return null;
    return { slot, waitMs: Math.max(0, Number(state.leaseUntilMs ?? 0n) - now.getTime()) };
  }

  private async account() {
    const account = (await this.cloudflare.getConfiguredAccountId()).trim().toLowerCase();
    return /^[a-f0-9]{32}$/.test(account) ? account : null;
  }

  async run(cutoff: Date, schedule: string, trigger: Run['trigger'], runId: string, signal?: AbortSignal) {
    const startedAt = new Date();
    const accountId = await this.account();
    if (!accountId) return { status: 'failed' as const, message: 'Configure a Cloudflare account before fetching logs.' };
    const slot = trigger === 'scheduled' ? cutoff : latestLogImportAt(schedule, cutoff) ?? cutoff;
    const state = await this.acquire(accountId, runId, schedule, slot);
    if (!state) return { status: 'partial' as const, message: 'A Log Explorer import is already running for this account.' };
    const run: Run = {
      state, id: runId, cutoff: BigInt(cutoff.getTime()), schedule, trigger, startedAt, problems: [], notes: [],
      inserted: { dns: 0, network: 0, http: 0, sessions: 0 }, duplicates: 0, fetched: 0, completed: 0, heartbeatAt: 0,
    };
    try {
      await this.prisma.logImportHistory.create({ data: {
        id: runId, accountId, trigger, job_name: job, started_at: startedAt,
        status: 'STARTED', leaseUntil: new Date(Number(state.leaseUntilMs)),
      } });
      try {
        const client = await this.cloudflare.createLogExplorerClient(signal);
        if (client.accountId !== accountId) throw new ExplorerError('The configured log account changed.', 'configuration');
        run.remote = client.metrics;
        for (const category of gatewayImportCategories) {
          if (signal?.aborted) {
            run.problems.push('CloudGate stopped before all datasets could finish.');
            break;
          }
          try {
            await this.heartbeat(run);
            const dataset = await client.dataset(category);
            if (dataset.unavailable.length) run.notes.push(labels[category] + ' fields unavailable: ' + dataset.unavailable.join(', ') + '.');
            await this.importDataset(client, dataset, run, BigInt(slot.getTime()));
          } catch (error) {
            run.problems.push(labels[category] + ': ' + safeProblem(error));
            logServerError('GatewayExplorerImport.importDataset', error, { provider: 'Cloudflare', stage: category });
          }
        }
      } catch (error) {
        run.problems.push(safeProblem(error));
        logServerError('GatewayExplorerImport.run', error, { provider: 'Cloudflare' });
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
    const now = Date.now();
    if (run.heartbeatAt + 25_000 > now) return;
    await this.prisma.$transaction(tx => renewExplorerLease(tx, run.state.accountId, run.id));
    run.heartbeatAt = now;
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
    if (pendingManual) await this.importWindow(client, dataset, run, 'manual', pendingManual.startMs, pendingManual.endMs);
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
  ) {
    const { accountId, cutoverMs } = run.state;
    const { category } = dataset;
    // Compare against whole seconds, keeping the first full second of upstream coverage.
    const upstreamFloor = ceilSecond(maximum(startMs, BigInt(dataset.createdAtMs), upstreamHorizon(run.startedAt)));
    const writeFrom = category === 'sessions' ? upstreamFloor : maximum(upstreamFloor, cutoverMs);
    const availableFromMs = writeFrom < endMs ? writeFrom : endMs;
    const key = { accountId_category_kind_endMs: { accountId, category, kind, endMs } };
    const window = await this.prisma.$transaction(async tx => {
      await renewExplorerLease(tx, accountId, run.id);
      const saved = await tx.gatewayLogExplorerWindow.findUnique({ where: key });
      if (saved?.status === 'SUCCESS' || saved?.status === 'GAP') return null;
      const startedAt = new Date();
      const remoteStart = upstreamFloor > endMs ? endMs : upstreamFloor;
      const savedCursor = explorerTimestamp(saved?.cursorAt) ?? 0n;
      const cursorAt = explorerIso(maximum(remoteStart * nanosecondsPerMs, savedCursor));
      const work = { runId: run.id, startedAt, availableFromMs, cursorAt, status: 'RUNNING', finishedAt: null };
      if (saved && saved.runId !== run.id && saved.status === 'RUNNING') {
        await this.recordAttempt(tx, saved, 'INTERRUPTED', 'The import stopped before this range was complete.');
      }
      return tx.gatewayLogExplorerWindow.upsert({ where: key,
        create: { accountId, category, kind, endMs, startMs, ...work },
        update: { ...work, attempts: { increment: 1 } },
      });
    });
    if (!window) return;

    const end = endMs * nanosecondsPerMs;
    const cursor = explorerTimestamp(window.cursorAt);
    if (cursor === null) throw new Error('The stored Log Explorer cursor is invalid.');
    const validate = { requests: 0 };
    try {
      for (let from = cursor; from < end;) {
        const to = from + hourMs * nanosecondsPerMs < end ? from + hourMs * nanosecondsPerMs : end;
        await this.fetchSlice(client, dataset, run, window, { from, to }, validate);
        from = to;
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
      const reason = 'Incomplete range ' + isoMs(window.startMs) + ' through ' + isoMs(endMs) + '. ' + safeProblem(error);
      await this.closeWindow(window, 'PENDING_RETRY', reason);
      throw new ExplorerError(reason, 'incomplete', undefined, undefined, { cause: error });
    }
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
    const outcome = { attempts, startedAt, finishedAt, status, reason };
    await tx.gatewayLogImportAttempt.upsert({
      where: { runId_category_windowStart: { runId, category, windowStart } },
      create: { runId, category, windowStart, windowEnd: new Date(Number(window.endMs)), ...outcome },
      update: outcome,
    });
  }

  private async finish(run: Run) {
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
    if (!queued) await this.prisma.logImportHistory.update({ where: { id: run.id }, data });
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
function ceilSecond(ms: bigint) { return (ms + 999n) / 1000n * 1000n; }

function upstreamHorizon(now: Date) {
  const configuredDays = Number(process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS);
  const days = Number.isInteger(configuredDays) && configuredDays >= 1 && configuredDays <= 365 ? configuredDays : defaultUpstreamDays;
  return maximum(gatewayLogRetentionCutoff(now), BigInt(now.getTime()) - BigInt(days) * dayMs);
}

function replayHours() {
  const hours = Number(process.env.GATEWAY_LOG_EXPLORER_REPLAY_HOURS ?? 1);
  return BigInt(Number.isInteger(hours) && hours >= 0 && hours <= 24 ? hours : 1) * hourMs;
}
