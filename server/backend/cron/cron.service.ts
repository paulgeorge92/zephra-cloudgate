import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { cronJobDefinitions } from './cron.jobs';
import { GatewayLogPageError } from '../cloudflare/gateway-log-pagination';
import { NotificationsService } from '../notifications/notifications.service';
import { GatewayLogStorageError, saveDnsPage, saveHttpPage, saveNetworkPage, type LogWriteCounts } from './gateway-log-storage';
import { claimGatewayLogWindow, completeGatewayLogWindow, failGatewayLogWindow, renewGatewayLogWindow, type ClaimedGatewayLogWindow } from './gateway-log-windows';
import { formatGatewayLogTime } from '../shared/gateway-log-time';
import { gatewayLogTimeZone, type GatewayLogCategory } from '../shared/types';
import { nextLogImportAt } from './log-import-schedule';
import { pruneGatewayLogs } from '../logs/gateway-log-retention';

const categoryLabels = { dns: 'DNS', network: 'Network', http: 'HTTP' };
const maxTimerDelay = 2_147_483_647;
const maxWindowsPerCategory = 7;

interface ImportRun {
  accountId: string;
  runId: string;
  cutoff: Date;
  problems: string[];
  notes: string[];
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
  private readonly timers = new Set<NodeJS.Timeout>();
  private stopped = false;

  constructor(
    private readonly configService: ConfigService,
    private readonly cloudflareService: CloudflareService,
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  onModuleInit() {
    const definition = cronJobDefinitions.cloudflare24HrLogs;
    this.scheduleJob(
      definition.envKey, this.configService.get<string>(definition.envKey) || definition.defaultSchedule,
      date => this.runCloudflare24HrLogs(date),
    );
    this.scheduleJob('Gateway log retention', '0 0 * * *', async () => {
      const removed = await pruneGatewayLogs(this.prisma);
      this.logger.log(`Pruned ${removed} expired Gateway log events.`);
    });
  }

  onModuleDestroy() {
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  private scheduleJob(label: string, expression: string, run: (date: Date) => Promise<void>) {
    if (this.stopped) return;
    const next = nextLogImportAt(expression);
    if (!next) {
      this.logger.error(`${label} has no valid occurrence in ${gatewayLogTimeZone}.`);
      return;
    }
    this.logger.log(`Scheduled ${label} with ${expression} (${gatewayLogTimeZone}).`);
    this.waitForJob(label, expression, next.getTime(), run);
  }

  private waitForJob(label: string, expression: string, dueAt: number, run: (date: Date) => Promise<void>) {
    const wait = Math.min(maxTimerDelay, Math.max(0, dueAt - Date.now()));
    const timer = setTimeout(async () => {
      this.timers.delete(timer);
      if (this.stopped) return;
      if (Date.now() < dueAt) {
        this.waitForJob(label, expression, dueAt, run);
        return;
      }
      try {
        await run(new Date(dueAt));
      } catch (error) {
        this.logger.error(`${label} failed.`, error as Error);
      } finally {
        this.scheduleJob(label, expression, run);
      }
    }, wait);
    this.timers.add(timer);
  }

  async runCloudflare24HrLogs(scheduledAt?: Date) {
    const job = cronJobDefinitions.cloudflare24HrLogs.name;
    const startedAt = new Date();
    const cutoff = new Date(Math.floor((scheduledAt ?? startedAt).getTime() / 1000) * 1000);
    const counts = { dns: emptyCounts(), l4: emptyCounts(), http: emptyCounts() };
    const problems: string[] = [];
    const notes: string[] = [];
    const windows: ImportRun['windows'] = [];
    let historyId: string | undefined;
    try {
      const history = await this.prisma.logImportHistory.create({
        data: { job_name: job, started_at: startedAt, status: 'STARTED', message: 'Import started' },
      });
      historyId = history.id;
    } catch {
      problems.push('SQLite could not record the start of the import.');
    }

    if (historyId) {
      try {
        const { accountId, dns, l4, http } = await this.cloudflareService.createGatewayLogReader();
        const run = { accountId, runId: historyId, cutoff, problems, notes, windows };
        await this.importCategory('dns', run, dns, saveDnsPage, counts.dns);
        await this.importCategory('network', run, l4, saveNetworkPage, counts.l4);
        await this.importCategory('http', run, http, saveHttpPage, counts.http);
      } catch {
        problems.push('CloudGate could not open a log reader for the configured Cloudflare account.');
      }
    }

    const inserted = { dns: counts.dns.inserted, l4: counts.l4.inserted, http: counts.http.inserted };
    const duplicates = { dns: counts.dns.duplicates, l4: counts.l4.duplicates, http: counts.http.duplicates };
    const expired = counts.dns.expired + counts.l4.expired + counts.http.expired;
    if (expired) notes.push(`Skipped ${expired} events older than 365 days.`);
    const summary = `Saved ${inserted.dns} DNS, ${inserted.l4} Network, ${inserted.http} HTTP logs. Skipped ${duplicates.dns + duplicates.l4 + duplicates.http} duplicates.`;
    if (historyId) {
      try {
        await this.prisma.logImportHistory.update({
          where: { id: historyId },
          data: {
            completed_at: new Date(), status: problems.length ? 'FAILED' : 'SUCCESS',
            message: [summary, ...problems, ...notes].join(' '),
          },
        });
      } catch {
        problems.push('SQLite could not record the import outcome.');
      }
    }

    const message = [summary, ...problems, ...notes].join(' ');
    if (problems.length) this.logger.error(message);
    else this.logger.log(message);
    try {
      await this.notificationsService.create({
        title: problems.length ? 'Cloudflare logs import failed' : 'Cloudflare logs import completed',
        message,
        type: 'cron',
        metadata: { job, counts: inserted, duplicates, windows },
      });
    } catch {
      this.logger.error('Could not create the Cloudflare logs import notification.');
    }
  }

  private async importCategory<T>(
    category: GatewayLogCategory,
    run: ImportRun,
    read: (from: number, to: number) => AsyncIterable<T[]>,
    store: (prisma: PrismaService, page: T[], accountId: string) => Promise<LogWriteCounts>,
    counts: LogWriteCounts,
  ) {
    const label = categoryLabels[category];
    try {
      for (let index = 0; index < maxWindowsPerCategory; index += 1) {
        const claim = await claimGatewayLogWindow(this.prisma, run.accountId, category, run.cutoff, run.runId);
        if (!claim) return;
        const { window } = claim;
        let status: ImportRun['windows'][number]['status'];
        if (claim.status === 'skipped') {
          status = 'SKIPPED';
          run.problems.push(`${describeWindow(window)} was skipped. ${claim.reason}`);
        } else {
          const problem = await this.importWindow(window, read, store, counts);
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
    } catch {
      run.problems.push(`SQLite could not advance ${label} log import history. CloudGate will recheck the window on the next scheduled run.`);
    }
  }

  private async importWindow<T>(
    window: ClaimedGatewayLogWindow,
    read: (from: number, to: number) => AsyncIterable<T[]>,
    store: (prisma: PrismaService, page: T[], accountId: string) => Promise<LogWriteCounts>,
    counts: LogWriteCounts,
  ) {
    try {
      const from = window.windowStart.getTime() / 1000;
      const to = window.windowEnd.getTime() / 1000;
      for await (const page of read(from, to)) {
        await renewGatewayLogWindow(this.prisma, window);
        const saved = await store(this.prisma, page, window.accountId);
        counts.inserted += saved.inserted;
        counts.duplicates += saved.duplicates;
        counts.expired += saved.expired;
      }
    } catch (error) {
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
