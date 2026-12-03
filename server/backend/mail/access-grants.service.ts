import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessPolicy } from '../cloudflare/cloudflare.types';
import { PrismaService } from '../prisma.service';
import { AccessGrantRules } from './access-grant-rules';
import { SmtpService } from './smtp.service';

type Snapshot = { accountId: string; policies: CloudflareAccessPolicy[] };
type LinkedSnapshot = { id: string; name: string; before: Snapshot };
type GrantEmail = Pick<Prisma.AccessGrantEmailCreateManyInput, 'accountId' | 'accessAppId' | 'applicationName' | 'recipient'>;

@Injectable()
export class AccessGrantsService {
  private readonly logger = new Logger(AccessGrantsService.name);

  constructor(private readonly cloudflare: CloudflareService, private readonly smtp: SmtpService, private readonly db: PrismaService) {}

  async snapshot(accessAppId?: string | null): Promise<Snapshot | undefined> {
    try {
      if (!await this.smtp.configured()) return;
      const accountId = await this.cloudflare.getConfiguredAccountId();
      if (!accountId) return;
      const policies = accessAppId ? await this.applicationPolicies(accessAppId) : [];
      return { accountId, policies };
    } catch {
      this.logger.warn('Could not capture the previous Access policies for grant email.');
    }
  }

  async snapshotLinked(policyId: string): Promise<LinkedSnapshot[]> {
    const before = await this.snapshot();
    if (!before) return [];
    try {
      const apps = await this.cloudflare.getAllAccessApps();
      const linked: LinkedSnapshot[] = [];
      for (const app of apps) {
        if (app.type === 'bookmark' || (app.policies && !app.policies.some(policy => policy.id === policyId))) continue;
        try {
          const policies = await this.applicationPolicies(app.id);
          if (policies.some(policy => policy.id === policyId)) linked.push({ id: app.id, name: app.name, before: { ...before, policies } });
        } catch {
          this.logger.warn('Could not verify a linked application for grant email.');
        }
      }
      return linked;
    } catch {
      this.logger.warn('Could not verify applications linked to the reusable policy for grant email.');
      return [];
    }
  }

  async prepare(before: Snapshot | undefined, accessAppId: string | null, applicationName: string): Promise<GrantEmail[]> {
    if (!before || !accessAppId) return [];
    try {
      if (before.accountId !== await this.cloudflare.getConfiguredAccountId()) return [];
      const app = await this.cloudflare.getAccessApp(accessAppId);
      if (!app.success || app.result?.id !== accessAppId || app.result.type === 'bookmark') return [];
      const after = await this.applicationPolicies(accessAppId);
      const recipients = await new AccessGrantRules(this.cloudflare).newlyAllowed(before.policies, after);
      return recipients.map(recipient => ({ accountId: before.accountId, accessAppId, applicationName, recipient }));
    } catch {
      this.logger.warn('Could not verify new Access grants for email after the Cloudflare change.');
      return [];
    }
  }

  async queueLinked(linked: LinkedSnapshot[]) {
    const emails: GrantEmail[] = [];
    for (const app of linked) emails.push(...await this.prepare(app.before, app.id, app.name));
    try {
      await this.enqueue(this.db, emails);
    } catch {
      this.logger.warn('The reusable policy was saved but its grant emails could not be queued.');
    }
  }

  async enqueue(db: Pick<Prisma.TransactionClient, 'accessGrantEmail'>, emails: GrantEmail[]) {
    if (emails.length) await db.accessGrantEmail.createMany({ data: emails });
  }

  async recipientDecision(accessAppId: string, recipient: string) {
    const policies = await this.applicationPolicies(accessAppId);
    return new AccessGrantRules(this.cloudflare).recipientDecision(policies, recipient);
  }

  private async applicationPolicies(accessAppId: string) {
    return this.cloudflare.getAccessApplicationPolicies(accessAppId);
  }
}
