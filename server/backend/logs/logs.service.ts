import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { gatewayLogCategories, type GatewayLogCategory, type GatewayLogImportStatus } from '../shared/types';
import { readGatewayEvents, readGatewayInsights } from './gateway-log-activity';

@Injectable()
export class LogsService {
  constructor(private readonly cloudflareService: CloudflareService, private readonly prisma: PrismaService) {}

  async getEvents(category: string, cursor?: string) {
    if (!gatewayLogCategories.includes(category as GatewayLogCategory)) {
      throw new BadRequestException('Choose DNS, Network, or HTTP Gateway logs.');
    }
    return readGatewayEvents(this.prisma, await this.activityAccountId(), category as GatewayLogCategory, cursor);
  }

  async getInsights(cursor?: string) {
    return readGatewayInsights(this.prisma, await this.activityAccountId(), cursor);
  }

  private async activityAccountId() {
    const accountId = (await this.cloudflareService.getConfiguredAccountId()).trim().toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(accountId)) throw new ServiceUnavailableException('Configure a Cloudflare account to view Gateway logs.');
    return accountId;
  }

  async getImportStatus(): Promise<GatewayLogImportStatus[]> {
    const accountId = (await this.cloudflareService.getConfiguredAccountId()).toLowerCase();
    const checkpoints = await this.prisma.gatewayLogCheckpoint.findMany({ where: { accountId } });
    const byCategory = new Map(checkpoints.map(checkpoint => [checkpoint.category, checkpoint]));
    return gatewayLogCategories.map(category => {
      const checkpoint = byCategory.get(category);
      return {
        category,
        lastSuccessfulFetchAt: checkpoint?.lastSuccessfulFetchAt.toISOString() ?? null,
        windowEnd: checkpoint?.windowEnd.toISOString() ?? null,
      };
    });
  }

  async getDNSLogs(query: string) {
    return this.cloudflareService.getDNSLogs(query);
  }

  async getNetworkLogs(query: string) {
    return this.cloudflareService.getNetworkLogs(query);
  }

  async getHTTPLogs(query: string) {
    return this.cloudflareService.getHTTPLogs(query);
  }
}
