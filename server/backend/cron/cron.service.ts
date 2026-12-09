import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { cronJobDefinitions } from './cron.jobs';
import { GatewayLogPageError } from '../cloudflare/gateway-log-pagination';
import { NotificationsService } from '../notifications/notifications.service';
import { GatewayNotificationService } from '../notifications/gateway-notification.service';
import { ServiceMonitorService } from '../notifications/service-monitor.service';
import { GatewayLogStorageError, saveDnsPage, saveHttpPage, saveNetworkPage, type LogWriteCounts } from './gateway-log-storage';
import { claimGatewayLogWindow, completeGatewayLogWindow, failGatewayLogWindow, gatewayLogLeaseMs, renewGatewayLogWindow, type ClaimedGatewayLogWindow } from './gateway-log-windows';
import { formatGatewayLogTime } from '../shared/gateway-log-time';
import { gatewayLogTimeZone, type GatewayLogCategory, type GatewayLogRun, type GatewayLogSchedule } from '../shared/types';
import { nextLogImportAt } from './log-import-schedule';
import { pruneGatewayLogs } from '../logs/gateway-log-retention';
import { dnsRankingEnabled, dnsRankingHourMs } from '../logs/gateway-dns-ranking-store';
import { pm2Maintenance } from '../updates/update-worker';
import { dnsRankingSchedule, GatewayDnsRankingJob } from './gateway-dns-ranking.job';
import { logServerError, outsideLogScope, runWithJob } from '../shared/server-logging';

const categoryLabels = { dns: 'DNS', network: 'Network', http: 'HTTP' };
const maxTimerDelay = 2_147_483_647;
const maxWindowsPerCategory = 7;
const scheduleKey = 'gateway_log_import_schedule';
const importJob = cronJobDefinitions.cloudflare24HrLogs;

interface ScheduledJob {
  expression: string;
  run: (date: Date) => Promise<void>;
  timer?: NodeJS.Timeout;
}

interface EventTimeBounds {
  from: number;
  to: number;
  receivedEvents: boolean;
}

interface ImportRun {
  accountId: string;
  runId: string;
  cutoff: Date;
  retryPending: boolean;
  problems: string[];
  notes: string[];
  eventTimes: EventTimeBounds;
  windows: {
    category: GatewayLogCategory;
    from: string;
    to: string;
    attempts: number;
    status: 'SUCCESS' | 'PENDING_RETRY' | 'SKIPPED';
  }[];
}

@Injectable()
export class CronService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CronService.name);
  private readonly jobs = new Map<string, ScheduledJob>();
  private stopped = false;
  private schedule?: Omit<GatewayLogSchedule, 'nextRunAt'>;
  private runStatus: GatewayLogRun | null = null;
  private activeImport?: Promise<void>;
  private rankingStartup?: NodeJS.Timeout;
  private rankingRun?: ReturnType<GatewayDnsRankingJob['run']>;

  constructor(
    private readonly configService: ConfigService,
    private readonly cloudflareService: CloudflareService,
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    @Optional() private readonly gatewayNotifications?: GatewayNotificationService,
    @Optional() private readonly serviceMonitor?: ServiceMonitorService,
    @Optional() private readonly dnsRankings?: GatewayDnsRankingJob,
  ) {}

  async onModuleInit() {
    this.scheduleJob('Gateway log retention', '0 0 * * *', async () => {
      const removed = await pruneGatewayLogs(this.prisma);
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

    if (this.dnsRankings && dnsRankingEnabled()) {
      this.scheduleJob('DNS blocking policy rankings', dnsRankingSchedule, async date => { await this.runDnsRankings(date); });
      this.resumeDnsRankings();
    }
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.rankingStartup);
    for (const job of this.jobs.values()) clearTimeout(job.timer);
    this.jobs.clear();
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

  getRunStatus() {
    return this.runStatus;
  }

  startManualImport() {
    const started = Boolean(this.beginImport('manual', new Date()));
    return { started, run: this.runStatus };
  }

  private beginImport(trigger: GatewayLogRun['trigger'], cutoff: Date) {
    if (this.activeImport || this.stopped) return;
    const run = { id: randomUUID(), trigger, startedAt: new Date().toISOString() };
    this.runStatus = { ...run, status: 'running' };
    this.activeImport = runWithJob('Gateway log import', async () => {
      try {
        const outcome = await this.runCloudflare24HrLogs(cutoff, trigger === 'scheduled', run.id);
        this.runStatus = { ...run, ...outcome };
      } catch (error) {
        this.runStatus = { ...run, status: 'failed', message: 'CloudGate could not complete the Gateway log import.' };
        logServerError('CronService.beginImport', error);
      }
    }, run.id).finally(() => {
      this.activeImport = undefined;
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

  async runCloudflare24HrLogs(scheduledAt?: Date, retryPending = true, runId: string = randomUUID()) {
    const job = importJob.name;
    const startedAt = new Date();
    const cutoff = new Date(Math.floor((scheduledAt ?? startedAt).getTime() / 1000) * 1000);
    const counts = { dns: emptyCounts(), l4: emptyCounts(), http: emptyCounts() };
    const problems: string[] = [];
    const notes: string[] = [];
    const eventTimes: EventTimeBounds = { from: Infinity, to: -Infinity, receivedEvents: false };
    const windows: ImportRun['windows'] = [];
    let historyId: string | undefined;
    let account: string | null = null;
    try {
      const configured = (await this.cloudflareService.getConfiguredAccountId()).trim().toLowerCase();
      account = /^[0-9a-f]{32}$/.test(configured) ? configured : null;
      const history = await this.prisma.logImportHistory.create({
        data: {
          id: runId, job_name: job, started_at: startedAt, status: 'STARTED', message: 'Import started',
          accountId: account, trigger: retryPending ? 'scheduled' : 'manual', leaseUntil: new Date(startedAt.getTime() + gatewayLogLeaseMs),
        },
      });
      historyId = history.id;
    } catch (error) {
      logServerError('CronService.runCloudflare24HrLogs', error, { stage: 'record import start' });
      problems.push('SQLite could not record the start of the import.');
    }

    if (historyId) {
      try {
        const { accountId, dns, l4, http } = await this.cloudflareService.createGatewayLogReader();
        if (account !== accountId.trim().toLowerCase() || !account) throw new Error('The configured Gateway account changed.');
        const run = { accountId: account, runId: historyId, cutoff, retryPending, problems, notes, windows, eventTimes };
        await this.importCategory('dns', run, dns, saveDnsPage, counts.dns);
        await this.importCategory('network', run, l4, saveNetworkPage, counts.l4);
        await this.importCategory('http', run, http, saveHttpPage, counts.http);
      } catch (error) {
        logServerError('CronService.runCloudflare24HrLogs', error, { stage: 'open Gateway log reader' });
        problems.push('CloudGate could not open a log reader for the configured Cloudflare account.');
      }
    }

    const inserted = { dns: counts.dns.inserted, l4: counts.l4.inserted, http: counts.http.inserted };
    const duplicates = { dns: counts.dns.duplicates, l4: counts.l4.duplicates, http: counts.http.duplicates };
    const expired = counts.dns.expired + counts.l4.expired + counts.http.expired;
    if (expired) notes.push(`Skipped ${expired} events older than 365 days.`);
    const duplicateCount = duplicates.dns + duplicates.l4 + duplicates.http;
    const summary = `Saved ${inserted.dns} DNS, ${inserted.l4} Network, ${inserted.http} HTTP logs. Skipped ${duplicateCount} duplicates.`;
    if (historyId) {
      try {
        const data = {
          completed_at: new Date(), status: problems.length ? 'FAILED' as const : 'SUCCESS' as const,
          leaseUntil: null, message: [summary, ...problems, ...notes].join(' '),
        };
        const queued = account && this.gatewayNotifications ? await this.gatewayNotifications.completeImport({
          ...data, accountId: account, runId: historyId, startedAt, trigger: retryPending ? 'scheduled' : 'manual',
          emailSummary: {
            counts: { dns: inserted.dns, network: inserted.l4, http: inserted.http, duplicates: duplicateCount },
            eventRange: Number.isFinite(eventTimes.from)
              ? { from: new Date(eventTimes.from).toISOString(), to: new Date(eventTimes.to).toISOString() }
              : eventTimes.receivedEvents ? 'unavailable' : null,
            problems, notes,
          },
        }).then(() => true).catch(error => {
          logServerError('CronService.runCloudflare24HrLogs', error, { stage: 'queue import notification' });
          return false;
        }) : false;
        if (!queued) await this.prisma.logImportHistory.update({ where: { id: historyId }, data });
      } catch (error) {
        logServerError('CronService.runCloudflare24HrLogs', error, { stage: 'record import outcome' });
        problems.push('SQLite could not record the import outcome.');
      }
    }

    const message = [summary, ...problems, ...notes].join(' ');
    this.logger.log(message);
    try {
      await this.notificationsService.create({
        title: problems.length ? 'Cloudflare logs import failed' : 'Cloudflare logs import completed',
        message,
        type: 'cron',
        metadata: { job, counts: inserted, duplicates, windows },
      });
    } catch (error) {
      logServerError('CronService.runCloudflare24HrLogs', error, { stage: 'create in-app import notification' });
    }
    return { status: problems.length ? 'failed' as const : 'success' as const, message };
  }

  private async importCategory<T extends { datetime: number }>(
    category: GatewayLogCategory,
    run: ImportRun,
    read: (from: number, to: number) => AsyncIterable<T[]>,
    store: (prisma: PrismaService, page: T[], accountId: string) => Promise<LogWriteCounts>,
    counts: LogWriteCounts,
  ) {
    const label = categoryLabels[category];
    try {
      for (let index = 0; index < maxWindowsPerCategory; index += 1) {
        const claim = await claimGatewayLogWindow(this.prisma, run.accountId, category, run.cutoff, run.runId, run.retryPending);
        if (!claim) return;
        if (claim.status === 'waiting') {
          run.notes.push(`${label} has an unfinished window that the scheduler will handle.`);
          return;
        }
        const { window } = claim;
        let status: ImportRun['windows'][number]['status'];
        if (claim.status === 'skipped') {
          status = 'SKIPPED';
          run.problems.push(`${describeWindow(window)} was skipped. ${claim.reason}`);
        } else {
          const problem = await this.importWindow(window, read, store, counts, run.eventTimes);
          if (problem) {
            status = await failGatewayLogWindow(this.prisma, window, problem);
            const outcome = status === 'PENDING_RETRY' ? 'will retry on the next scheduled run.' : 'was skipped after its retry failed.';
            run.problems.push(`${describeWindow(window)} ${outcome} ${problem}`);
          } else {
            await completeGatewayLogWindow(this.prisma, window);
            status = 'SUCCESS';
          }
        }
        run.windows.push({
          category, from: window.windowStart.toISOString(), to: window.windowEnd.toISOString(), attempts: window.attempts, status,
        });
        if (status === 'PENDING_RETRY' || window.windowEnd >= run.cutoff) return;
      }
      run.notes.push(`${label} catch-up will continue on the next scheduled run.`);
    } catch (error) {
      logServerError('CronService.importCategory', error, { stage: category });
      run.problems.push(`SQLite could not advance ${label} log import history. CloudGate will recheck the window on the next scheduled run.`);
    }
  }

  private async importWindow<T extends { datetime: number }>(
    window: ClaimedGatewayLogWindow,
    read: (from: number, to: number) => AsyncIterable<T[]>,
    store: (prisma: PrismaService, page: T[], accountId: string) => Promise<LogWriteCounts>,
    counts: LogWriteCounts,
    eventTimes: EventTimeBounds,
  ) {
    try {
      const from = window.windowStart.getTime() / 1000;
      const to = window.windowEnd.getTime() / 1000;
      for await (const page of read(from, to)) {
        if (page.length) eventTimes.receivedEvents = true;
        for (const { datetime } of page) {
          if (typeof datetime !== 'number') continue;
          const time = new Date(datetime * 1000).getTime();
          if (!Number.isFinite(time)) continue;
          eventTimes.from = Math.min(eventTimes.from, time);
          eventTimes.to = Math.max(eventTimes.to, time);
        }
        await renewGatewayLogWindow(this.prisma, window);
        const saved = await store(this.prisma, page, window.accountId);
        counts.inserted += saved.inserted;
        counts.duplicates += saved.duplicates;
        counts.expired += saved.expired;
      }
    } catch (error) {
      logServerError('CronService.importWindow', error, { stage: window.category });
      if (error instanceof GatewayLogPageError || error instanceof GatewayLogStorageError) return error.message;
      return 'CloudGate could not complete this log window.';
    }
    return undefined;
  }
}

function describeWindow(window: ClaimedGatewayLogWindow) {
  const start = formatGatewayLogTime(window.windowStart.toISOString(), true);
  const end = formatGatewayLogTime(window.windowEnd.toISOString(), true);
  return `${categoryLabels[window.category]} window from ${start} to ${end}`;
}

function emptyCounts(): LogWriteCounts {
  return { inserted: 0, duplicates: 0, expired: 0 };
}
