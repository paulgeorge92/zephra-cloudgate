import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { gatewayLogCategories, type GatewayLogCategory, type GatewayLogImportStatus, type GatewayLogLabels } from '../shared/types';
import { readGatewayEventDetail, readGatewayEvents, readGatewayInsights } from './gateway-log-activity';
import { readGatewayAnalytics } from './gateway-log-analytics';
import { readGatewayLogLabels } from './gateway-log-labels';
import { gatewayLogRange } from './gateway-log-range';

@Injectable()
export class LogsService {
  private labelCache?: { accountId: string; expiresAt: number; data: Promise<GatewayLogLabels> };

  constructor(private readonly cloudflareService: CloudflareService, private readonly prisma: PrismaService) {}

  private activityCategory(category: string) {
    if (!gatewayLogCategories.includes(category as GatewayLogCategory)) {
      throw new BadRequestException('Choose DNS, Network, or HTTP Gateway logs.');
    }
    return category as GatewayLogCategory;
  }

  async getEvents(category: string, cursor?: string, days?: string, until?: string) {
    const selected = this.activityCategory(category);
    const range = days === undefined && until === undefined ? undefined : gatewayLogRange(days, until);
    return readGatewayEvents(this.prisma, await this.activityAccountId(), selected, cursor, range);
  }

  async getEventDetail(category: string, id: string) {
    const selected = this.activityCategory(category);
    return readGatewayEventDetail(this.prisma, await this.activityAccountId(), selected, id);
  }

  async getAnalytics(view: string, days?: string, until?: string) {
    const selected = view === 'overview' ? view : this.activityCategory(view);
    const range = gatewayLogRange(days, until);
    return readGatewayAnalytics(this.prisma, await this.activityAccountId(), selected, range);
  }

  async getLabels() {
    const accountId = await this.activityAccountId();
    if (this.labelCache?.accountId === accountId && this.labelCache.expiresAt > Date.now()) {
      return this.labelCache.data;
    }
    const data = readGatewayLogLabels(this.cloudflareService, accountId).catch(() => ({ policies: [], devices: [] }));
    this.labelCache = { accountId, data, expiresAt: Date.now() + 120_000 };
    return data;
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
