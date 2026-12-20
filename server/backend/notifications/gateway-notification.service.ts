import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, type GatewayNotificationDelivery } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { mailAddress } from '../mail/mail-address';
import { importEmailTiming, type ImportEmailDetails, type ImportEmailSummary, type NotificationEmailDetails, type ServiceEmailDetails } from '../mail/notification-email';
import { SmtpDeliveryError, SmtpService } from '../mail/smtp.service';
import { readGatewayAnalytics } from '../logs/gateway-log-analytics';
import { gatewayLogRange } from '../logs/gateway-log-range';
import { PrismaService } from '../prisma.service';
import { SetupService } from '../setup/setup.service';
import { formatGatewayLogTime } from '../shared/gateway-log-time';
import type { GatewayNotificationDeliveryStatus } from '../shared/types';
import { formatGatewayWeek, gatewayWeekEnd, summarizeGatewayWeek } from './gateway-weekly-insights';
import { TelegramDeliveryError, TelegramService } from './telegram.service';
import { pm2Maintenance } from '../updates/update-worker';
import { logServerError, runWithJob } from '../shared/server-logging';

const pollMs = 10_000;
const interruptedMs = 5 * 60_000;
type Destination = { channel: GatewayNotificationDeliveryStatus['channel']; recipient: string };
type Message = {
  accountId: string; eventKey: string; runId: string | null; subject: string; body: string;
  emailBody?: string; emailDetails?: NotificationEmailDetails;
};
type FinalImport = {
  accountId: string; runId: string; trigger: 'manual' | 'scheduled'; startedAt: Date;
  completed_at: Date; status: 'SUCCESS' | 'PARTIAL' | 'FAILED'; message: string;
  emailSummary?: ImportEmailSummary;
};

@Injectable()
export class GatewayNotificationService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private processing = false;

  constructor(
    private readonly db: PrismaService,
    private readonly cloudflare: CloudflareService,
    private readonly setup: SetupService,
    private readonly smtp: SmtpService,
    private readonly telegram: TelegramService,
  ) {}

  onModuleInit() {
    const drain = () => void runWithJob('Gateway notification queue', () => this.drain().catch(error => {
      logServerError('GatewayNotificationService.drain', error);
    }));
    this.timer = setInterval(drain, pollMs);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async completeImport(run: FinalImport) {
    const { accountId, runId, status, completed_at, message } = run;
    const recipients = await this.destinationsForAccount(accountId).catch(error => {
      logServerError('GatewayNotificationService.completeImport', error, { stage: 'read notification destinations' });
      return [];
    });
    const emailDetails: ImportEmailDetails | undefined = run.emailSummary && {
      kind: 'import', ...run.emailSummary, trigger: run.trigger, failed: status !== 'SUCCESS', partial: status === 'PARTIAL',
      durationMs: Math.max(0, completed_at.getTime() - run.startedAt.getTime()),
    };
    const delivery: Message = {
      accountId, eventKey: `import:${runId}`, runId,
      subject: status === 'SUCCESS' ? 'CloudGate Gateway import completed' :
        status === 'PARTIAL' ? 'CloudGate Gateway import partially completed' : 'CloudGate Gateway import failed',
      body: [
        `${run.trigger === 'manual' ? 'Manual' : 'Scheduled'} import`,
        `Started ${formatGatewayLogTime(run.startedAt.toISOString(), true)}`,
        `Finished ${formatGatewayLogTime(completed_at.toISOString(), true)}`,
        '', message,
      ].join('\n'),
      emailBody: emailDetails && [...importEmailTiming(emailDetails), '', message].join('\n'),
      emailDetails,
    };
    await this.db.$transaction(async tx => {
      const updated = await tx.logImportHistory.updateMany({ where: { id: runId, accountId, status: 'STARTED' },
        data: { status, completed_at, message, leaseUntil: null } });
      if (!updated.count) return;
      await enqueue(tx, delivery, recipients);
    });
  }

  async weekly(scheduledAt: Date) {
    const accountId = await this.readyAccount();
    if (!accountId) return;
    const recipients = await this.destinations();
    if (!recipients.length) return;
    const until = gatewayWeekEnd(scheduledAt);
    const analytics = await readGatewayAnalytics(this.db, accountId, 'overview', gatewayLogRange('7', String(until)));
    if (accountId !== await this.readyAccount()) return;
    const summary = summarizeGatewayWeek(analytics);
    await enqueue(this.db, {
      accountId, runId: null, eventKey: `weekly:${until}`,
      subject: 'CloudGate weekly Gateway insights', body: formatGatewayWeek(summary), emailDetails: { kind: 'weekly', ...summary },
    }, recipients);
  }

  async prepareServiceAlerts(accountId: string) {
    const recipients = await this.destinationsForAccount(accountId);
    return (tx: Prisma.TransactionClient, eventKey: string, subject: string, body: string, emailDetails: ServiceEmailDetails) =>
      enqueue(tx, { accountId, eventKey, subject, body, runId: null, emailDetails }, recipients);
  }

  async drain() {
    if (this.processing || pm2Maintenance()) return;
    this.processing = true;
    try {
      await this.db.gatewayNotificationDelivery.updateMany({
        where: { status: 'SENDING', updatedAt: { lt: new Date(Date.now() - interruptedMs) } },
        data: { status: 'UNCERTAIN', failure: 'Delivery was interrupted before CloudGate received confirmation.', body: null, emailDetails: null },
      });
      const accountId = await this.readyAccount();
      if (!accountId) return;
      const pending = await this.db.gatewayNotificationDelivery.findMany({
        where: { status: 'PENDING' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 12,
      });
      for (const row of pending) {
        if (accountId !== await this.readyAccount()) break;
        await runWithJob('Gateway notification delivery', () => this.deliver(row, accountId), row.id);
      }
    } finally {
      this.processing = false;
    }
  }

  private async readyAccount() {
    if (!await this.setup.isSetupComplete()) return null;
    const id = (await this.cloudflare.getConfiguredAccountId()).trim().toLowerCase();
    return /^[0-9a-f]{32}$/.test(id) ? id : null;
  }

  private async destinationsForAccount(accountId: string) {
    return accountId === await this.readyAccount() ? this.destinations() : [];
  }

  private async adminRecipient() {
    const admin = await this.db.localAdmin.findFirst({ select: { email: true } });
    const email = mailAddress(admin?.email ?? '');
    return email && await this.smtp.configured() ? email : null;
  }

  private async destinations(): Promise<Destination[]> {
    const [email, telegram] = await Promise.allSettled([this.adminRecipient(), this.telegram.settings()]);
    const configured: Destination[] = [];
    if (email.status === 'fulfilled' && email.value) configured.push({ channel: 'email', recipient: email.value });
    if (telegram.status === 'fulfilled' && telegram.value.tokenConfigured) configured.push({ channel: 'telegram', recipient: telegram.value.chatId });
    if (email.status === 'rejected') logServerError('GatewayNotificationService.destinations', email.reason, { stage: 'email' });
    if (telegram.status === 'rejected') logServerError('GatewayNotificationService.destinations', telegram.reason, { stage: 'telegram' });
    return configured;
  }

  private async deliver(row: GatewayNotificationDelivery, accountId: string) {
    let recipient: string | null = null;
    if (row.accountId === accountId && row.channel === 'email') recipient = await this.adminRecipient();
    if (row.accountId === accountId && row.channel === 'telegram') {
      const settings = await this.telegram.settings();
      if (settings.tokenConfigured) recipient = settings.chatId;
    }
    if (recipient !== row.recipient || !row.body) {
      await this.db.gatewayNotificationDelivery.updateMany({
        where: { id: row.id, status: 'PENDING' },
        data: { status: 'CANCELLED', failure: 'The saved account or notification destination changed.', body: null, emailDetails: null },
      });
      return;
    }
    const claimed = await this.db.gatewayNotificationDelivery.updateMany({
      where: { id: row.id, status: 'PENDING' }, data: { status: 'SENDING' },
    });
    if (!claimed.count) return;
    let status: GatewayNotificationDeliveryStatus['status'] = 'SENT';
    let failure: string | null = null;
    try {
      if (row.channel === 'email') await this.smtp.sendNotification(row.recipient, row.subject, row.body, row.emailDetails);
      else await this.telegram.sendNotification(row.recipient, row.subject, row.body);
    } catch (error) {
      logServerError('GatewayNotificationService.deliver', error, { stage: row.channel });
      if (error instanceof SmtpDeliveryError || error instanceof TelegramDeliveryError) {
        status = error.uncertain ? 'UNCERTAIN' : 'FAILED';
        failure = error.message;
      } else {
        status = 'UNCERTAIN';
        failure = 'CloudGate did not receive delivery confirmation.';
      }
    }
    await this.db.gatewayNotificationDelivery.updateMany({
      where: { id: row.id, status: 'SENDING' }, data: { status, failure, body: null, emailDetails: null },
    });
  }
}

async function enqueue(db: Pick<PrismaService, '$executeRaw'>, message: Message, recipients: Destination[]) {
  if (!recipients.length) return;
  const now = new Date().toISOString();
  const details = message.emailDetails ? JSON.stringify(message.emailDetails) : null;
  const rows = recipients.map(({ channel, recipient }) => Prisma.sql`(
    ${randomUUID()}, ${message.accountId}, ${message.eventKey}, ${message.runId}, ${channel}, ${recipient},
    ${message.subject}, ${channel === 'email' ? message.emailBody ?? message.body : message.body},
    ${channel === 'email' ? details : null}, 'PENDING', ${now}, ${now}
  )`);
  await db.$executeRaw`
    INSERT INTO "GatewayNotificationDelivery"
      ("id", "accountId", "eventKey", "runId", "channel", "recipient", "subject", "body", "emailDetails", "status", "createdAt", "updatedAt")
    VALUES ${Prisma.join(rows)}
    ON CONFLICT ("accountId", "eventKey", "channel") DO NOTHING
  `;
}
