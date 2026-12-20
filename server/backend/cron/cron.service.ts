import { BadRequestException, ConflictException, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { cronJobDefinitions } from './cron.jobs';
import { NotificationsService } from '../notifications/notifications.service';
import { GatewayNotificationService } from '../notifications/gateway-notification.service';
import { ServiceMonitorService } from '../notifications/service-monitor.service';
import { gatewayLogTimeZone, type GatewayLogRun, type GatewayLogSchedule } from '../shared/types';
import { nextLogImportAt } from './log-import-schedule';
import { GatewayExplorerImport } from './log-explorer-import';
import { logExplorerRangeLimits, parseLogExplorerDateRange } from './log-explorer-range';
import { pruneGatewayLogs } from '../logs/gateway-log-retention';
import { dnsRankingEnabled, dnsRankingHourMs } from '../logs/gateway-dns-ranking-store';
import { pm2Maintenance } from '../updates/update-worker';
import { dnsRankingSchedule, GatewayDnsRankingJob } from './gateway-dns-ranking.job';
import { logServerError, outsideLogScope, runWithJob } from '../shared/server-logging';
import { AnalyticsService } from '../analytics/analytics.service';

const maxTimerDelay = 2_147_483_647;
const scheduleKey = 'gateway_log_import_schedule';
const importJob = cronJobDefinitions.cloudflare24HrLogs;

interface ScheduledJob {
  expression: string;
  run: (date: Date) => Promise<void>;
  timer?: NodeJS.Timeout;
}

@Injectable()
export class CronService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CronService.name);
  private readonly jobs = new Map<string, ScheduledJob>();
  private stopped = false;
  private schedule?: Omit<GatewayLogSchedule, 'nextRunAt'>;
  private runStatus: GatewayLogRun | null = null;
  private activeImport?: Promise<void>;
  private importAbort?: AbortController;
  private explorerStartup?: NodeJS.Timeout;
  private rangeRecoveryAttempts = 0;
  private readonly explorerImport: GatewayExplorerImport;
  private rankingStartup?: NodeJS.Timeout;
  private rankingRun?: ReturnType<GatewayDnsRankingJob['run']>;

  constructor(
    private readonly configService: ConfigService,
    cloudflareService: CloudflareService,
    private readonly prisma: PrismaService,
    notificationsService: NotificationsService,
    @Optional() private readonly gatewayNotifications?: GatewayNotificationService,
    @Optional() private readonly serviceMonitor?: ServiceMonitorService,
    @Optional() private readonly dnsRankings?: GatewayDnsRankingJob,
    @Optional() private readonly analytics?: AnalyticsService,
  ) {
    this.explorerImport = new GatewayExplorerImport(prisma, cloudflareService, notificationsService, gatewayNotifications);
  }

  async onModuleInit() {
    this.scheduleJob('Gateway log retention', '0 0 * * *', async () => {
      const removed = await pruneGatewayLogs(this.prisma);
      if (removed) this.analytics?.wake();
      this.logger.log(`Pruned ${removed} expired Gateway log events.`);
    });
    if (this.gatewayNotifications) {
      const notifications = this.gatewayNotifications;
      this.scheduleJob('Weekly Gateway insights', '0 18 * * 1', date => notifications.weekly(date));
    }
    if (this.serviceMonitor) {
      const monitor = this.serviceMonitor;
      this.scheduleJob('Service alerts', '*/5 * * * *', date => monitor.check(date));
    }
    const fromEnv = this.configService.get<string>(importJob.envKey);
    const saved = await this.prisma.configuration.findFirst({ where: { name: scheduleKey }, orderBy: { id: 'asc' } });
    this.applySchedule(saved?.value || fromEnv || importJob.defaultSchedule, saved?.value ? 'saved' : fromEnv ? 'environment' : 'default');

    this.resumeExplorerImport();

    if (this.dnsRankings && dnsRankingEnabled()) {
      this.scheduleJob('DNS blocking policy rankings', dnsRankingSchedule, async date => { await this.runDnsRankings(date); });
      this.resumeDnsRankings();
    }
  }

  async onModuleDestroy() {
    this.stopped = true;
    this.importAbort?.abort();
    clearTimeout(this.rankingStartup);
    clearTimeout(this.explorerStartup);
    for (const job of this.jobs.values()) clearTimeout(job.timer);
    this.jobs.clear();
    await this.activeImport?.catch(() => undefined);
    await this.rankingRun?.catch(() => undefined);
  }

  private async runDnsRankings(slot: Date) {
    if (this.rankingRun) await this.rankingRun;
    if (this.stopped || pm2Maintenance()) return;
    this.rankingRun ??= this.dnsRankings?.run(slot, () => this.stopped || pm2Maintenance()).finally(() => {
      this.rankingRun = undefined;
    });
    return this.rankingRun;
  }

  private resumeDnsRankings() {
    if (this.stopped) return;
    const retry = () => {
      if (this.stopped) return;
      this.rankingStartup = setTimeout(() => this.resumeDnsRankings(), 30_000);
      this.rankingStartup.unref();
    };
    if (pm2Maintenance()) {
      retry();
      return;
    }
    const slot = nextLogImportAt(dnsRankingSchedule, new Date(Date.now() - 12 * dnsRankingHourMs));
    if (slot) void runWithJob('DNS ranking startup recovery', async () => {
      try {
        if (await this.runDnsRankings(slot) === 'busy') retry();
      } catch (error) {
        logServerError('CronService.resumeDnsRankings', error);
      }
    });
  }

  private resumeExplorerImport(delay = 0) {
    if (this.stopped) return;
    clearTimeout(this.explorerStartup);
    const schedule = this.schedule;
    if (!schedule) return;
    this.explorerStartup = outsideLogScope(() => setTimeout(() => {
      if (this.stopped || this.schedule !== schedule || pm2Maintenance()) return;
      void this.explorerImport.recoveryDue(schedule.expression).then(async recovery => {
        if (!recovery || this.stopped || this.schedule !== schedule) return;
        if (recovery.waitMs) {
          this.resumeExplorerImport(recovery.waitMs + 50);
          return;
        }
        if (!this.activeImport) await this.beginImport(recovery.range ? 'manual' : 'scheduled',
          recovery.range ? new Date() : recovery.slot, recovery.range);
      }).catch(error => logServerError('CronService.resumeExplorerImport', error));
    }, delay));
    this.explorerStartup.unref();
  }

  getSchedule(): GatewayLogSchedule {
    const schedule = this.schedule ?? { expression: importJob.defaultSchedule, source: 'default' };
    return { ...schedule, nextRunAt: nextLogImportAt(schedule.expression)?.toISOString() ?? null };
  }

  async saveSchedule(value: unknown) {
    if (typeof value !== 'string' || value.length > 128) throw new BadRequestException('Enter a valid five-field cron expression.');
    const expression = value.trim().split(/\s+/).join(' ');
    if (!nextLogImportAt(expression)) throw new BadRequestException('Enter a five-field cron expression with a valid run time.');
    await this.prisma.$transaction(async tx => {
      const existing = await tx.configuration.findFirst({ where: { name: scheduleKey }, orderBy: { id: 'asc' } });
      if (existing) {
        await tx.configuration.update({ where: { id: existing.id }, data: { value: expression } });
      } else {
        await tx.configuration.create({ data: { name: scheduleKey, value: expression } });
      }
    });
    this.applySchedule(expression, 'saved');
    return this.getSchedule();
  }

  async getRunStatus() {
    const persisted = await this.explorerImport.latestRun();
    if (!this.runStatus) return persisted;
    if (persisted && Date.parse(persisted.startedAt) >= Date.parse(this.runStatus.startedAt)) return persisted;
    return this.runStatus;
  }

  getManualImportRangeLimits() { return logExplorerRangeLimits(); }

  async startManualImport(range?: unknown) {
    const parsedRange = range === undefined ? undefined : parseLogExplorerDateRange(range);
    const active = await this.explorerImport.activeRun();
    if (active) return { started: false, run: active };
    if (parsedRange) this.rangeRecoveryAttempts = 0;
    const started = Boolean(this.beginImport('manual', new Date(), parsedRange));
    return { started, run: this.runStatus };
  }

  async cancelImport(runId: string) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const run = await this.explorerImport.requestCancel(runId);
        if (this.runStatus?.id === runId) this.importAbort?.abort();
        return run;
      } catch (error) {
        // The first status response can reach the browser before the worker inserts its history row.
        if (!(error instanceof ConflictException) || this.runStatus?.id !== runId || !this.activeImport || attempt >= 19) throw error;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
  }

  private beginImport(trigger: GatewayLogRun['trigger'], cutoff: Date,
    range?: { startMs: bigint; endMs: bigint; recover?: boolean }) {
    if (this.activeImport || this.stopped) return;
    const run = { id: randomUUID(), trigger, startedAt: new Date().toISOString() };
    const controller = new AbortController();
    this.importAbort = controller;
    this.runStatus = { ...run, status: 'running' };
    this.activeImport = runWithJob('Gateway log import', async () => {
      try {
        const outcome = await this.runCloudflare24HrLogs(cutoff, trigger === 'scheduled', run.id, controller.signal, range);
        this.runStatus = { ...run, ...outcome };
        this.analytics?.wake();
        if (range && outcome.status !== 'success' && outcome.status !== 'cancelled' && !this.stopped && this.rangeRecoveryAttempts < 3) {
          this.rangeRecoveryAttempts += 1;
          this.resumeExplorerImport(60_000 * 2 ** (this.rangeRecoveryAttempts - 1));
        } else if (range && outcome.status === 'success') {
          this.rangeRecoveryAttempts = 0;
        }
      } catch (error) {
        this.runStatus = { ...run, status: 'failed', message: 'CloudGate could not complete the Gateway log import.' };
        logServerError('CronService.beginImport', error);
        if (range && !this.stopped && this.rangeRecoveryAttempts < 3) {
          this.rangeRecoveryAttempts += 1;
          this.resumeExplorerImport(60_000 * 2 ** (this.rangeRecoveryAttempts - 1));
        }
      }
    }, run.id).finally(() => {
      this.activeImport = undefined;
      this.importAbort = undefined;
    });
    return this.activeImport;
  }

  private applySchedule(expression: string, source: GatewayLogSchedule['source']) {
    const schedule = { expression, source };
    this.schedule = schedule;
    this.scheduleJob(importJob.envKey, expression, async date => {
      if (this.activeImport) await this.activeImport;
      if (this.schedule !== schedule) return;
      await this.beginImport('scheduled', date);
      if (this.runStatus?.status !== 'cancelled') this.resumeExplorerImport(5_000);
    });
  }

  private scheduleJob(label: string, expression: string, run: (date: Date) => Promise<void>) {
    clearTimeout(this.jobs.get(label)?.timer);
    const job = { expression, run };
    this.jobs.set(label, job);
    this.waitForJob(label, job);
  }

  private waitForJob(label: string, job: ScheduledJob, dueAt?: number) {
    if (this.stopped || this.jobs.get(label) !== job) return;
    const next = dueAt ?? nextLogImportAt(job.expression)?.getTime();
    if (!next) {
      logServerError('CronService.waitForJob', { message: `The job has no valid occurrence in ${gatewayLogTimeZone}.` }, { stage: label });
      return;
    }
    const wait = Math.min(maxTimerDelay, Math.max(0, next - Date.now()));
    job.timer = outsideLogScope(() => setTimeout(async () => {
      if (this.stopped || this.jobs.get(label) !== job) return;
      if (Date.now() < next) {
        this.waitForJob(label, job, next);
        return;
      }
      await runWithJob(label, async () => {
        try {
          if (!pm2Maintenance()) await job.run(new Date(next));
        } catch (error) {
          logServerError('CronService.waitForJob', error);
        } finally {
          this.waitForJob(label, job);
        }
      });
    }, wait));
  }

  async runCloudflare24HrLogs(scheduledAt?: Date, scheduled = true, runId: string = randomUUID(), signal?: AbortSignal,
    range?: { startMs: bigint; endMs: bigint; recover?: boolean }) {
    const cutoff = new Date(Math.floor((scheduledAt?.getTime() ?? Date.now()) / 1000) * 1000);
    return this.explorerImport.run(cutoff, this.getSchedule().expression, scheduled ? 'scheduled' : 'manual', runId, signal, range);
  }
}
