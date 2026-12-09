import { ConflictException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { AccessGrantEmail } from '@prisma/client';
import { isIP } from 'node:net';
import { getPrivateAccessDestination } from '../applications/application-fields';
import { matchesWarpDestination } from '../applications/application-private-routing';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication } from '../cloudflare/cloudflare.types';
import { PrismaService } from '../prisma.service';
import { ApplicationExposureTypeEnum, type AccessGrantEmailHistory, type AccessGrantEmailStatus } from '../shared/types';
import type { AccessGrantMessage } from './access-grant-email';
import { AccessGrantsService } from './access-grants.service';
import { SmtpDeliveryError, SmtpService } from './smtp.service';
import { pm2Maintenance } from '../updates/update-worker';
import { logServerError, runWithJob } from '../shared/server-logging';

const intervalMs = 10000;
const interruptedAfterMs = 5 * 60 * 1000;
const pageSize = 25;

@Injectable()
export class AccessGrantMailService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private processing = false;

  constructor(private readonly db: PrismaService, private readonly cloudflare: CloudflareService,
    private readonly grants: AccessGrantsService, private readonly smtp: SmtpService) {}

  onModuleInit() {
    this.timer = setInterval(() => void runWithJob('Access grant email queue', () => this.drain().catch(error => {
      logServerError('AccessGrantMailService.drain', error);
    })), intervalMs);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async history(page: number): Promise<AccessGrantEmailHistory> {
    const accountId = await this.cloudflare.getConfiguredAccountId();
    if (!accountId) return { emails: [], hasMore: false };
    const rows = await this.db.accessGrantEmail.findMany({
      where: { accountId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize + 1,
    });
    const emails = rows.slice(0, pageSize).map(({ id, applicationName, recipient, status, failure, createdAt }) => ({
      id, applicationName, recipient, status: status as AccessGrantEmailStatus['status'], failure, createdAt: createdAt.toISOString(),
    }));
    return { emails, hasMore: rows.length > pageSize };
  }

  async retry(id: string, confirmUncertain: boolean) {
    const accountId = await this.cloudflare.getConfiguredAccountId();
    const row = await this.db.accessGrantEmail.findFirst({ where: { id, accountId } });
    if (!row) throw new NotFoundException('Access grant email not found.');
    if (row.status !== 'FAILED' && !(row.status === 'UNCERTAIN' && confirmUncertain)) {
      throw new ConflictException('Only failed emails can be retried. Confirm before retrying an email with unconfirmed delivery.');
    }
    const updated = await this.db.accessGrantEmail.updateMany({
      where: { id, accountId, status: row.status }, data: { status: 'PENDING', failure: null },
    });
    if (!updated.count) throw new ConflictException('This email changed. Refresh the delivery history.');
    return { id };
  }

  async drain() {
    if (this.processing || pm2Maintenance()) return;
    this.processing = true;
    try {
      await this.db.accessGrantEmail.updateMany({
        where: { status: 'SENDING', updatedAt: { lt: new Date(Date.now() - interruptedAfterMs) } },
        data: { status: 'UNCERTAIN', failure: 'Delivery was interrupted. Retrying may send the email twice.' },
      });
      const accountId = await this.cloudflare.getConfiguredAccountId();
      if (!accountId || await this.db.applicationRollback.findUnique({ where: { slot: 1 }, select: { id: true } })) return;
      const rows = await this.db.accessGrantEmail.findMany({ where: { status: 'PENDING', accountId }, orderBy: { createdAt: 'asc' }, take: 10 });
      for (const row of rows) {
        if (accountId !== await this.cloudflare.getConfiguredAccountId() ||
          await this.db.applicationRollback.findUnique({ where: { slot: 1 }, select: { id: true } })) return;
        await runWithJob('Access grant email delivery', () => this.deliver(row), row.id);
      }
    } finally {
      this.processing = false;
    }
  }

  private async deliver(row: AccessGrantEmail) {
    const claimed = await this.db.accessGrantEmail.updateMany({ where: { id: row.id, status: 'PENDING' }, data: { status: 'SENDING' } });
    if (!claimed.count) return;
    const outcome = await this.attempt(row);
    await this.db.accessGrantEmail.updateMany({ where: { id: row.id, status: 'SENDING' }, data: outcome });
  }

  private async attempt(row: AccessGrantEmail): Promise<{ status: AccessGrantEmailStatus['status']; failure: string | null }> {
    let message: AccessGrantMessage;
    try {
      const response = await this.cloudflare.getAccessApp(row.accessAppId);
      if (!response.success || response.result?.id !== row.accessAppId) throw new Error('Access application was not confirmed.');
      const app = response.result;
      const permission = app.type === 'bookmark' ? 'denied' : await this.grants.recipientDecision(row.accessAppId, row.recipient);
      if (permission === 'unknown') return { status: 'FAILED', failure: 'CloudGate could not verify this recipient’s current Access rules.' };
      if (permission !== 'explicit') {
        return { status: 'CANCELLED', failure: 'CloudGate could no longer verify this recipient’s access.' };
      }
      if (row.accountId !== await this.cloudflare.getConfiguredAccountId()) {
        return { status: 'FAILED', failure: 'Reconnect the original Cloudflare account before retrying.' };
      }
      const projection = await this.db.application.findUnique({
        where: { accessAppId: row.accessAppId }, select: { name: true, exposureType: true, destinationUrl: true, logoUrl: true },
      });
      const publicAddress = publicLink(app);
      const privateAccess = projection?.exposureType === ApplicationExposureTypeEnum.WARP ||
        (!publicAddress && app.destinations?.some(destination => destination.type === 'private') === true);
      message = {
        name: projection?.name || row.applicationName,
        logoUrl: projection ? projection.logoUrl : app.logo_url,
        privateAccess,
        link: privateAccess ? privateLink(app, projection?.destinationUrl) : publicAddress,
      };
    } catch (error) {
      if (error instanceof CloudflareRequestError && error.status === 404) {
        return { status: 'CANCELLED', failure: 'The Cloudflare Access application was removed.' };
      }
      logServerError('AccessGrantMailService.attempt', error, { stage: 'recheck Access' });
      return { status: 'FAILED', failure: 'CloudGate could not recheck Access. Check the Cloudflare connection before retrying.' };
    }
    try {
      await this.smtp.sendGrant(row.recipient, message);
      return { status: 'SENT', failure: null };
    } catch (error) {
      logServerError('AccessGrantMailService.attempt', error, { stage: 'send email' });
      if (error instanceof SmtpDeliveryError) return { status: error.uncertain ? 'UNCERTAIN' : 'FAILED', failure: error.message };
      return { status: 'UNCERTAIN', failure: 'CloudGate did not receive delivery confirmation. Retrying may send the email twice.' };
    }
  }
}

function publicLink(app: CloudflareAccessApplication) {
  const destinations = app.destinations?.length
    ? app.destinations.flatMap(item => item.type === 'public' && item.uri ? [item.uri] : [])
    : app.self_hosted_domains?.length ? app.self_hosted_domains : app.domain ? [app.domain] : [];
  for (const destination of destinations) {
    try {
      const url = new URL(destination.includes('://') ? destination : 'https://' + destination);
      if (url.protocol === 'https:' && url.hostname.includes('.') && !isIP(url.hostname) && !url.hostname.includes('*') &&
          !url.username && !url.password && !url.search && !url.hash) return url;
    } catch {
      continue;
    }
  }
}

function privateLink(app: CloudflareAccessApplication, origin?: string) {
  if (!origin) return;
  try {
    const url = new URL(origin);
    if (!['https:', 'http:'].includes(url.protocol) || url.search || url.hash) return;
    const expected = getPrivateAccessDestination(origin);
    if (app.destinations?.some(destination => destination.type === 'private' &&
        matchesWarpDestination(destination, { ...expected, vnet_id: destination.vnet_id }))) return url;
  } catch {
    // The saved origin may be missing or may be a destination for a native client.
  }
}
