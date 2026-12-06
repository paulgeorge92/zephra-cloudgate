import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { cronJobDefinitions } from './cron.jobs';
import { GatewayLogPageError } from '../cloudflare/gateway-log-pagination';
import { NotificationsService } from '../notifications/notifications.service';
import { GatewayLogStorageError, saveDnsPage, saveHttpPage, saveNetworkPage, type LogWriteCounts } from './gateway-log-storage';

@Injectable()
export class CronService implements OnModuleInit {
  private readonly logger = new Logger(CronService.name);
  private cronJobs: { [name: string]: NodeJS.Timeout } = {};

  constructor(
    private readonly configService: ConfigService,
    private readonly cloudflareService: CloudflareService,
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  onModuleInit() {
    this.scheduleCronJob(cronJobDefinitions.cloudflare24HrLogs.name, this.configService.get<string>(cronJobDefinitions.cloudflare24HrLogs.envKey) || cronJobDefinitions.cloudflare24HrLogs.defaultSchedule, async () => {
      await this.runCloudflare24HrLogs();
    });
  }

  private scheduleCronJob(name: string, cronExpression: string, callback: () => Promise<void>) {
    const intervalMs = this.getNextCronDelayMs(cronExpression);

    if (intervalMs === null) {
      this.logger.error(`Invalid cron expression for job ${name}: ${cronExpression}`);
      return;
    }

    this.logger.log(`Scheduling cron job ${name} to run at: ${cronExpression}`);
    this.cronJobs[name] = setTimeout(async () => {
      try {
        await callback();
      } catch (error) {
        this.logger.error(`Cron job ${name} failed`, error as Error);
      } finally {
        this.scheduleCronJob(name, cronExpression, callback);
      }
    }, intervalMs);
  }

  private getNextCronDelayMs(cronExpression: string): number | null {
    const parts = cronExpression.trim().split(' ');
    if (parts.length !== 5) {
      return null;
    }

    const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
    const now = new Date();
    const next = new Date(now.getTime() + 60 * 1000);

    while (true) {
      if (this.matchCronField(next.getMinutes(), minute) && this.matchCronField(next.getHours(), hour) && this.matchCronField(next.getDate(), dayOfMonth) && this.matchCronField(next.getMonth() + 1, month) && this.matchCronField(next.getDay(), dayOfWeek)) {
        return next.getTime() - now.getTime();
      }
      next.setTime(next.getTime() + 60 * 1000);
    }
  }

  private matchCronField(value: number, field: string): boolean {
    if (field === '*') {
      return true;
    }
    if (field.includes(',')) {
      return field.split(',').some((part) => this.matchCronField(value, part));
    }
    if (field.includes('/')) {
      const [range, step] = field.split('/');
      const stepValue = Number(step);
      if (Number.isNaN(stepValue) || stepValue <= 0) {
        return false;
      }
      if (range === '*') {
        return value % stepValue === 0;
      }
      const [start, end] = range.split('-').map(Number);
      return value >= start && value <= end && (value - start) % stepValue === 0;
    }
    if (field.includes('-')) {
      const [start, end] = field.split('-').map(Number);
      return value >= start && value <= end;
    }
    return Number(field) === value;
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
        const { dns, l4, http } = await this.cloudflareService.createGatewayLogReader(from, to);
        await this.importCategory('DNS', dns, saveDnsPage, counts.dns, problems);
        await this.importCategory('Network', l4, saveNetworkPage, counts.l4, problems);
        await this.importCategory('HTTP', http, saveHttpPage, counts.http, problems);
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
    label: string,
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
    } catch (error) {
      if (error instanceof GatewayLogPageError) problems.push(error.message);
      else if (error instanceof GatewayLogStorageError) problems.push(`${label} logs. ${error.message}`);
      else problems.push(`CloudGate could not import ${label} logs.`);
    }
  }
}

function emptyCounts(): LogWriteCounts {
  return { inserted: 0, duplicates: 0 };
}
