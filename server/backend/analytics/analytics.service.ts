import { BadRequestException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { PrismaService } from '../prisma.service';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { logServerError, runWithJob } from '../shared/server-logging';
import { reportBounds, reportDate } from './analytics-dirty';
import { refreshAnalyticsObservations } from './analytics-observations';
import { analyticsWorkerRuntime } from './analytics-worker-runtime';
import { readVerifiedMappings, publishMappingObservations } from './analytics-mapping-lifecycle';

const leaseMs = 180_000n;
const dayMs = 86_400_000;
type Result = { status: 'published' | 'stale' | 'failed' | 'missing'; coreRows?: number; dimensionRows?: number; error?: string };

@Injectable()
export class AnalyticsService implements OnModuleInit, OnModuleDestroy {
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private worker?: Worker;
  private mappingAttempt?: { hash: string; at: number };

  constructor(private readonly prisma: PrismaService, private readonly cloudflare: CloudflareService) {}

  onModuleInit() { this.wake(15_000); }
  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.worker?.terminate();
    await this.active?.catch(() => undefined);
  }

  wake(delay = 0) {
    if (this.stopped || this.active) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      let nextDelay = 60_000;
      this.active = runWithJob('Background analytics', () => this.process())
        .then(more => { if (more) nextDelay = 0; })
        .catch(error => logServerError('AnalyticsService.process', error))
        .finally(() => { this.active = undefined; this.wake(nextDelay); });
    }, delay);
    this.timer.unref();
  }

  private async accountId() {
    const id = (await this.cloudflare.getConfiguredAccountId()).trim().toLowerCase();
    return /^[0-9a-f]{32}$/.test(id) ? id : null;
  }

  private async process(): Promise<boolean> {
    const accountId = await this.accountId();
    if (!accountId || this.stopped) return false;
    const token = randomUUID();
    const now = BigInt(Date.now());
    const acquired = await this.prisma.$executeRaw`
      INSERT INTO "AnalyticsState" ("accountId", "leaseToken", "leaseUntilMs") VALUES (${accountId}, ${token}, ${now + leaseMs})
      ON CONFLICT ("accountId") DO UPDATE SET "leaseToken" = excluded."leaseToken", "leaseUntilMs" = excluded."leaseUntilMs"
      WHERE "AnalyticsState"."leaseUntilMs" IS NULL OR "AnalyticsState"."leaseUntilMs" <= ${now}
    `;
    if (!acquired) return false;
    const heartbeat = setInterval(() => {
      void this.prisma.analyticsState.updateMany({ where: { accountId, leaseToken: token },
        data: { leaseUntilMs: BigInt(Date.now()) + leaseMs } }).catch(error => logServerError('AnalyticsService.heartbeat', error));
    }, 30_000);
    heartbeat.unref();
    try {
      await this.prisma.analyticsRun.updateMany({ where: { accountId, status: 'running', finishedAt: null },
        data: { status: 'interrupted', finishedAt: new Date(),
          error: 'The analytics process stopped before this date completed.' } });
      const stateBeforeScan = await this.prisma.analyticsState.findUnique({ where: { accountId }, select: { pausedAt: true } });
      if (stateBeforeScan?.pausedAt) return false;
      await this.initializeBackfill(accountId, token);
      await this.refreshServiceMapping(accountId, token).catch(error =>
        logServerError('AnalyticsService.refreshServiceMapping', error));
      let publishedAny = false;
      let processed = 0;
      for (let count = 0; count < 8 && !this.stopped; count++) {
        const state = await this.prisma.analyticsState.findUnique({ where: { accountId }, select: { pausedAt: true, leaseToken: true } });
        if (state?.pausedAt || state?.leaseToken !== token) break;
        const row = await this.prisma.$queryRaw<{ reportDate: string; sourceRevision: bigint }[]>`
          SELECT "reportDate", "sourceRevision" FROM "AnalyticsPartition" WHERE "accountId" = ${accountId}
            AND "sourceRevision" > "publishedRevision" AND "status" = 'dirty'
            AND ("nextRetryAt" IS NULL OR "nextRetryAt" <= ${new Date()})
          ORDER BY "reportDate" DESC LIMIT 1
        `;
        if (!row.length) break;
        const date = row[0].reportDate;
        const sourceRevision = row[0].sourceRevision;
        const runId = randomUUID();
        await this.prisma.analyticsRun.create({ data: { id: runId, accountId, trigger: 'dirty', status: 'running', reportDate: date } });
        try {
          const result = await this.build(accountId, date, token);
          if (result.status === 'failed') throw new Error(result.error || 'Analytics build failed.');
          if (result.status === 'published') publishedAny = true;
          await this.prisma.analyticsRun.update({ where: { id: runId }, data: { status: result.status,
            finishedAt: new Date(), coreRows: result.coreRows ?? 0, dimensionRows: result.dimensionRows ?? 0 } });
          processed++;
        } catch (error) {
          await this.prisma.$transaction(async tx => {
            const state = await tx.analyticsState.findUnique({ where: { accountId },
              select: { leaseToken: true, leaseUntilMs: true } });
            const previous = await tx.analyticsPartition.findUniqueOrThrow({ where: { accountId_reportDate: { accountId, reportDate: date } } });
            if (this.stopped || state?.leaseToken !== token || !state.leaseUntilMs || state.leaseUntilMs <= BigInt(Date.now()) ||
              previous.sourceRevision !== sourceRevision) {
              await tx.analyticsRun.update({ where: { id: runId }, data: { status: 'interrupted', finishedAt: new Date(),
                error: 'The lease or source revision changed while this date was building.' } });
              return;
            }
            await tx.analyticsRun.update({ where: { id: runId }, data: { status: 'failed', finishedAt: new Date(),
              error: 'Analytics build failed. Check server diagnostics for the full error.' } });
            const attempts = previous.attempts + 1;
            await tx.analyticsPartition.update({ where: { accountId_reportDate: { accountId, reportDate: date } },
              data: { status: attempts >= 5 ? 'failed' : 'dirty', attempts,
                nextRetryAt: attempts >= 5 ? null : new Date(Date.now() + Math.min(6 * 3_600_000, 30_000 * 2 ** (attempts - 1))),
                lastError: 'Analytics build failed. Check server diagnostics for the full error.' } });
          });
          logServerError('AnalyticsService.build', error, { stage: date });
          break;
        }
      }
      if (publishedAny) await refreshAnalyticsObservations(this.prisma, accountId)
        .catch(error => logServerError('AnalyticsService.refreshObservations', error));
      return processed === 8;
    } finally {
      clearInterval(heartbeat);
      await this.prisma.analyticsState.updateMany({ where: { accountId, leaseToken: token },
        data: { leaseToken: null, leaseUntilMs: null } });
    }
  }

  private async initializeBackfill(accountId: string, token: string) {
    const state = await this.prisma.analyticsState.findUnique({ where: { accountId } });
    if (state?.backfillInitializedAt) return;
    // The four indexed source scans run only once after the additive migration.
    // A crash before the final state update is safe: duplicate dates are ignored.
    const cutoff = BigInt(Date.now() - 365 * dayMs);
    const tables = [
      ['CloudflareDNSLog', 'eventTimeMs'], ['CloudflareNetworkLog', 'eventTimeMs'],
      ['CloudflareHTTPLog', 'eventTimeMs'], ['CloudflareNetworkSession', 'sessionEndMs'],
    ] as const;
    for (const [table, column] of tables) {
      const dates = await this.prisma.$queryRawUnsafe<{ date: string }[]>(
        `SELECT DISTINCT date(("${column}" / 1000) + 19800, 'unixepoch') AS date FROM "${table}" ` +
          `WHERE "sourceAccountId" = ? AND "${column}" >= ? AND "${column}" IS NOT NULL`, accountId, cutoff);
      for (const row of dates) {
        if (!row.date) continue;
        await this.prisma.$executeRaw`
          INSERT INTO "AnalyticsPartition" ("accountId", "reportDate", "sourceRevision", "status")
          VALUES (${accountId}, ${row.date}, 1, 'dirty')
          ON CONFLICT ("accountId", "reportDate") DO NOTHING
        `;
      }
    }
    await this.prisma.analyticsState.updateMany({ where: { accountId, leaseToken: token },
      data: { backfillInitializedAt: new Date() } });
  }

  private async refreshServiceMapping(accountId: string, token: string) {
    const readApps = () => this.prisma.application.findMany({ select: {
      id: true, name: true, publicUrl: true, destinationUrl: true, tunnelId: true, accessAppId: true, exposureType: true,
    }, orderBy: { id: 'asc' } });
    const mappingHash = (apps:Awaited<ReturnType<typeof readApps>>) => createHash('sha256').update(JSON.stringify(apps.map(app=>
      [app.id,app.publicUrl,app.destinationUrl,app.tunnelId,app.accessAppId,app.exposureType]))).digest('hex');
    const apps = await readApps();
    const hash = mappingHash(apps);
    if (this.mappingAttempt?.hash === hash && Date.now() - this.mappingAttempt.at < 10 * 60_000) return;
    this.mappingAttempt = { hash, at: Date.now() };
    const candidates = await readVerifiedMappings(this.cloudflare, apps);
    if(await this.accountId()!==accountId || mappingHash(await readApps())!==hash){this.mappingAttempt=undefined;return;}
    await publishMappingObservations(this.prisma, accountId, token, candidates, BigInt(Date.now()), hash);
  }

  private build(accountId: string, date: string, token: string): Promise<Result> {
    return new Promise((resolve, reject) => {
      const runtime = analyticsWorkerRuntime();
      const worker = new Worker(runtime.path, { execArgv: runtime.execArgv, workerData: {
        databasePath: this.prisma.databasePath, accountId, date, token,
      } });
      this.worker = worker;
      let settled = false;
      worker.once('message', (result: Result) => { settled = true; resolve(result); });
      worker.once('error', error => { settled = true; reject(error); });
      worker.once('exit', code => {
        if (!settled) reject(new Error(`Analytics worker exited with code ${code}.`));
        if (this.worker === worker) this.worker = undefined;
      });
    });
  }

  async status() {
    const accountId = await this.accountId();
    if (!accountId) throw new BadRequestException('Configure a Cloudflare account first.');
    const [counts, lastRun, lastPublished, state] = await Promise.all([
      this.prisma.analyticsPartition.groupBy({ by: ['status'], where: { accountId }, _count: true }),
      this.prisma.analyticsRun.findFirst({ where: { accountId }, orderBy: { startedAt: 'desc' } }),
      this.prisma.analyticsPartition.findFirst({ where: { accountId, publishedAt: { not: null } }, orderBy: { publishedAt: 'desc' } }),
      this.prisma.analyticsState.findUnique({ where: { accountId }, select: { pausedAt: true, backfillInitializedAt: true } }),
    ]);
    return { counts: Object.fromEntries(counts.map(row => [row.status, row._count])), lastRun,
      pausedAt: state?.pausedAt?.toISOString() ?? null,
      backfillInitializedAt: state?.backfillInitializedAt?.toISOString() ?? null,
      running: lastRun?.status === 'running',
      lastPublished: lastPublished ? { reportDate: lastPublished.reportDate,
        publishedRevision: lastPublished.publishedRevision.toString(),
        publishedAt: lastPublished.publishedAt?.toISOString() ?? null } : null };
  }

  async runIncremental() {
    const accountId = await this.accountId();
    if (!accountId) throw new BadRequestException('Configure a Cloudflare account first.');
    const now = BigInt(Date.now());
    const state = await this.prisma.analyticsState.findUnique({ where: { accountId }, select: { pausedAt: true, leaseUntilMs: true } });
    if (state?.pausedAt) return { queued: 0, accepted: false, reason: 'paused' as const };
    if (state?.leaseUntilMs && state.leaseUntilMs > now) return { queued: 0, accepted: false, reason: 'running' as const };
    const eligible = await this.prisma.analyticsPartition.count({ where: { accountId, OR: [
      { status: 'dirty', OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: new Date() } }] },
      { status: 'failed', attempts: { lt: 5 }, OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: new Date() } }] },
    ] } });
    if (eligible) await this.prisma.analyticsPartition.updateMany({ where: { accountId, status: 'failed', attempts: { lt: 5 }, OR: [
      { nextRetryAt: null }, { nextRetryAt: { lte: new Date() } },
    ] }, data: { status: 'dirty', nextRetryAt: null } });
    this.wake();
    return { queued: eligible, accepted: true, reason: 'queued' as const };
  }

  async observations() {
    const accountId = await this.accountId();
    if (!accountId) throw new BadRequestException('Configure a Cloudflare account first.');
    const latest = reportDate(BigInt(Date.now() - dayMs));
    return this.prisma.analyticsObservation.findMany({ where: { accountId, endDate: latest },
      select: { ruleId: true, severity: true, title: true, detail: true, computedAt: true },
      orderBy: { ruleId: 'asc' } });
  }

  async setPaused(paused: boolean) {
    const accountId = await this.accountId();
    if (!accountId) throw new BadRequestException('Configure a Cloudflare account first.');
    await this.prisma.$executeRaw`
      INSERT INTO "AnalyticsState" ("accountId", "pausedAt") VALUES (${accountId}, ${paused ? new Date() : null})
      ON CONFLICT ("accountId") DO UPDATE SET "pausedAt" = excluded."pausedAt"
    `;
    if (!paused) this.wake();
    return { paused };
  }

  async enqueue(start: string, end: string) {
    const accountId = await this.accountId();
    if (!accountId) throw new BadRequestException('Configure a Cloudflare account first.');
    let from: number; let to: number;
    try { from = Number(reportBounds(start).start); to = Number(reportBounds(end).start); }
    catch { throw new BadRequestException('Choose valid local calendar dates.'); }
    if (from > to || to - from >= 365 * dayMs || to > Date.now() + dayMs) {
      throw new BadRequestException('Choose up to 365 retained dates.');
    }
    let queued = 0;
    for (let at = from; at <= to; at += dayMs) {
      const date = new Date(at + 330 * 60_000).toISOString().slice(0, 10);
      await this.prisma.$executeRaw`
        INSERT INTO "AnalyticsPartition" ("accountId", "reportDate", "sourceRevision", "status") VALUES (${accountId}, ${date}, 1, 'dirty')
        ON CONFLICT ("accountId", "reportDate") DO UPDATE SET "sourceRevision" = "sourceRevision" + 1,
          "status" = 'dirty', "attempts" = 0, "nextRetryAt" = NULL
      `;
      queued++;
    }
    this.wake();
    return { queued };
  }
}
