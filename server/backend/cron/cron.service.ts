import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { cronJobDefinitions } from './cron.jobs';
import { GatewayLogPageError } from '../cloudflare/gateway-log-pagination';
import { NotificationsService } from '../notifications/notifications.service';
import { GatewayLogStorageError, saveDnsPage, saveGatewayLogCheckpoint, saveHttpPage, saveNetworkPage, type LogWriteCounts } from './gateway-log-storage';
import { gatewayLogTimeZone, type GatewayLogCategory } from '../shared/types';
import { nextLogImportAt } from './log-import-schedule';

const categoryLabels = { dns: 'DNS', network: 'Network', http: 'HTTP' };
const maxTimerDelay = 2_147_483_647;

@Injectable()
export class CronService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CronService.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly configService: ConfigService,
    private readonly cloudflareService: CloudflareService,
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  onModuleInit() {
    const definition = cronJobDefinitions.cloudflare24HrLogs;
    this.scheduleNextImport(this.configService.get<string>(definition.envKey) || definition.defaultSchedule);
  }

  onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private scheduleNextImport(expression: string) {
    if (this.stopped) return;
    const next = nextLogImportAt(expression);
    if (!next) {
      this.logger.error(`${cronJobDefinitions.cloudflare24HrLogs.envKey} has no valid occurrence in ${gatewayLogTimeZone}.`);
      return;
    }
    this.logger.log(`Scheduled Cloudflare logs import with ${expression} (${gatewayLogTimeZone}).`);
    this.waitForImport(expression, next.getTime());
  }

  private waitForImport(expression: string, dueAt: number) {
    const wait = Math.min(maxTimerDelay, Math.max(0, dueAt - Date.now()));
    this.timer = setTimeout(async () => {
      if (this.stopped) return;
      if (Date.now() < dueAt) {
        this.waitForImport(expression, dueAt);
        return;
      }
      try {
        await this.runCloudflare24HrLogs();
      } catch (error) {
        this.logger.error('Cloudflare logs import failed.', error as Error);
      } finally {
        this.scheduleNextImport(expression);
      }
    }, wait);
  }

  async runCloudflare24HrLogs() {
    const job = cronJobDefinitions.cloudflare24HrLogs.name;
    const startedAt = new Date();
    const to = Math.floor(startedAt.getTime() / 1000);
    const from = to - 24 * 60 * 60;
    const counts = { dns: emptyCounts(), l4: emptyCounts(), http: emptyCounts() };
    const problems: string[] = [];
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
        const { accountId, dns, l4, http } = await this.cloudflareService.createGatewayLogReader(from, to);
        const window = { accountId, windowEnd: new Date(to * 1000) };
        await this.importCategory('dns', window, dns, saveDnsPage, counts.dns, problems);
        await this.importCategory('network', window, l4, saveNetworkPage, counts.l4, problems);
        await this.importCategory('http', window, http, saveHttpPage, counts.http, problems);
      } catch {
        problems.push('CloudGate could not open a log reader for the configured Cloudflare account.');
      }
    }

    const inserted = { dns: counts.dns.inserted, l4: counts.l4.inserted, http: counts.http.inserted };
    const duplicates = { dns: counts.dns.duplicates, l4: counts.l4.duplicates, http: counts.http.duplicates };
    const summary = `Saved ${inserted.dns} DNS, ${inserted.l4} Network, ${inserted.http} HTTP logs. Skipped ${duplicates.dns + duplicates.l4 + duplicates.http} duplicates.`;
    if (historyId) {
      try {
        await this.prisma.logImportHistory.update({
          where: { id: historyId },
          data: {
            completed_at: new Date(), status: problems.length ? 'FAILED' : 'SUCCESS',
            message: [summary, ...problems].join(' '),
          },
        });
      } catch {
        problems.push('SQLite could not record the import outcome.');
      }
    }

    const message = [summary, ...problems].join(' ');
    if (problems.length) this.logger.error(message);
    else this.logger.log(message);
    try {
      await this.notificationsService.create({
        title: problems.length ? 'Cloudflare logs import failed' : 'Cloudflare logs import completed',
        message,
        type: 'cron',
        metadata: { job, counts: inserted, duplicates, window: { from, to } },
      });
    } catch {
      this.logger.error('Could not create the Cloudflare logs import notification.');
    }
  }

  private async importCategory<T>(
    category: GatewayLogCategory,
    window: { accountId: string; windowEnd: Date },
    pages: AsyncIterable<T[]>,
    store: (prisma: PrismaService, page: T[]) => Promise<LogWriteCounts>,
    counts: LogWriteCounts,
    problems: string[],
  ) {
    try {
      for await (const page of pages) {
        const saved = await store(this.prisma, page);
        counts.inserted += saved.inserted;
        counts.duplicates += saved.duplicates;
      }
      await saveGatewayLogCheckpoint(this.prisma, window.accountId, category, window.windowEnd, new Date());
    } catch (error) {
      const label = categoryLabels[category];
      if (error instanceof GatewayLogPageError) problems.push(error.message);
      else if (error instanceof GatewayLogStorageError) problems.push(`${label} logs. ${error.message}`);
      else problems.push(`CloudGate could not import ${label} logs.`);
    }
  }
}

function emptyCounts(): LogWriteCounts {
  return { inserted: 0, duplicates: 0 };
}
