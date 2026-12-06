import { Injectable } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { gatewayLogCategories, type GatewayLogImportStatus } from '../shared/types';

@Injectable()
export class LogsService {
  constructor(private readonly cloudflareService: CloudflareService, private readonly prisma: PrismaService) {}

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
