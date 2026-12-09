import { Injectable, Logger } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { refreshDnsPolicyRankings } from '../logs/gateway-dns-ranking';
import { PrismaService } from '../prisma.service';

export const dnsRankingSchedule = '0 1,13 * * *';

@Injectable()
export class GatewayDnsRankingJob {
  private readonly logger = new Logger(GatewayDnsRankingJob.name);

  constructor(private readonly prisma: PrismaService, private readonly cloudflare: CloudflareService) {}

  async run(slot: Date, shouldStop: () => boolean) {
    const accountId = (await this.cloudflare.getConfiguredAccountId()).trim().toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(accountId) || shouldStop()) return;

    const start = Date.now();
    const result = await refreshDnsPolicyRankings(this.prisma, accountId, slot, shouldStop);
    if (result === 'refreshed') this.logger.log(`Refreshed DNS blocking policy rankings in ${Date.now() - start} ms.`);
    return result;
  }
}
