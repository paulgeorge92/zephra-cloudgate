import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { gatewayImportCategories, gatewayLogCategories, type GatewayLogCategory, type GatewayLogImportStatus, type GatewayLogLabels } from '../shared/types';
import { readGatewayEventDetail, readGatewayEvents, readGatewayExportEvents, readGatewayInsights } from './gateway-log-activity';
import { readGatewayAnalytics, readGatewayTotals } from './gateway-log-analytics';
import { readGatewayLogLabels } from './gateway-log-labels';
import { gatewayLogRange } from './gateway-log-range';
import { gatewayLogFilters, type GatewayLogFilterQuery } from './gateway-log-filters';
import { logGroupKey, logGroupMode, readGatewayGroups } from './gateway-log-groups';
import { readGatewayHistory } from './gateway-log-history';
import { gatewayEventsCsv, gatewayExportColumns } from './gateway-log-export';
import { gatewayLogExportLimits } from '../shared/gateway-log-columns';
import { logServerError } from '../shared/server-logging';
import { readSessionAnalytics, readSessionUsage } from './log-explorer-sessions';
import { readGatewayEventMetrics } from './log-explorer-event-metrics';

export interface GatewayLogQuery extends GatewayLogFilterQuery {
  cursor?: string;
  days?: string;
  until?: string;
  from?: string;
  grouping?: string;
  group?: string;
  columns?: string;
  part?: string;
}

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

  async getEvents(category: string, cursor?: string, days?: string, until?: string, query: GatewayLogQuery = {}) {
    const selected = this.activityCategory(category);
    const range = days === undefined && until === undefined && query.from === undefined ? undefined : gatewayLogRange(days, until, query.from);
    const group = query.grouping === undefined && query.group === undefined ? undefined :
      { mode: logGroupMode(query.grouping), key: logGroupKey(query.group) };
    return readGatewayEvents(this.prisma, await this.activityAccountId(), selected, cursor, range,
      gatewayLogFilters(query), group);
  }

  async getGroups(category: string, query: GatewayLogQuery) {
    const selected = this.activityCategory(category);
    const mode = logGroupMode(query.grouping);
    const range = gatewayLogRange(query.days, query.until, query.from);
    const filters = gatewayLogFilters(query);
    return readGatewayGroups(this.prisma, await this.activityAccountId(), selected, mode, range, filters, query.cursor);
  }

  async exportEvents(category: string, query: GatewayLogQuery) {
    const selected = this.activityCategory(category);
    const range = gatewayLogRange(query.days, query.until, query.from);
    if (range.end - range.start > gatewayLogExportLimits.days * 86_400_000) {
      throw new BadRequestException(`Choose a date range of ${gatewayLogExportLimits.days} days or less to export Gateway logs.`);
    }
    const columns = gatewayExportColumns(selected, query.columns);
    const filters = gatewayLogFilters(query);
    const group = query.grouping === undefined && query.group === undefined ? undefined :
      { mode: logGroupMode(query.grouping), key: logGroupKey(query.group) };
    const accountId = await this.activityAccountId();
    const events = await readGatewayExportEvents(this.prisma, accountId, selected, { range, filters, group }, gatewayLogExportLimits.rows);
    const labels = events.length && columns.some(column => ['device', 'policy', 'policyName'].includes(column))
      ? await this.labelsForAccount(accountId) : { policies: [], devices: [] };
    if (accountId !== await this.activityAccountId()) {
      throw new ServiceUnavailableException('The configured Cloudflare account changed. Reload the Logs page to export.');
    }
    return { filename: `gateway-${selected}.csv`, data: gatewayEventsCsv(events, columns, labels) };
  }

  async getEventDetail(category: string, id: string) {
    const selected = this.activityCategory(category);
    return readGatewayEventDetail(this.prisma, await this.activityAccountId(), selected, id);
  }

  async getAnalytics(view: string, days?: string, until?: string, query: GatewayLogQuery = {}) {
    const selected = view === 'overview' ? view : this.activityCategory(view);
    const range = gatewayLogRange(days, until);
    const { part } = query;
    if (part !== undefined && part !== 'series' && part !== 'rankings') throw new BadRequestException('Choose a valid analytics section.');
    return readGatewayAnalytics(this.prisma, await this.activityAccountId(), selected, range, gatewayLogFilters(query), part);
  }

  async getTotals(query: GatewayLogQuery) {
    const range = gatewayLogRange(query.days, query.until);
    const filters = gatewayLogFilters(query);
    return readGatewayTotals(this.prisma, await this.activityAccountId(), range, filters);
  }

  async getImportHistory(cursor?: string, activeId?: string) {
    return readGatewayHistory(this.prisma, await this.activityAccountId(), cursor, activeId);
  }

  async getLabels() {
    return this.labelsForAccount(await this.activityAccountId());
  }

  private labelsForAccount(accountId: string) {
    if (this.labelCache?.accountId === accountId && this.labelCache.expiresAt > Date.now()) {
      return this.labelCache.data;
    }
    const previous = this.labelCache?.accountId === accountId ? this.labelCache.data : undefined;
    if (previous) {
      const stale = previous.catch(() => ({ policies: [], devices: [] }));
      const entry = { accountId, data: stale, expiresAt: Date.now() + 120_000 };
      this.labelCache = entry;
      void stale.then(fallback => readGatewayLogLabels(this.cloudflareService, accountId, fallback))
        .then(labels => { if (this.labelCache === entry) entry.data = Promise.resolve(labels); })
        .catch(error => logServerError('LogsService.labelsForAccount', error, { severity: 'warn', provider: 'Cloudflare' }));
      return stale;
    }
    const data = readGatewayLogLabels(this.cloudflareService, accountId).catch(error => {
        logServerError('LogsService.labelsForAccount', error, { severity: 'warn', provider: 'Cloudflare' });
        return { policies: [], devices: [] };
      });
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
    const accountId = (await this.cloudflareService.getConfiguredAccountId()).trim().toLowerCase();
    const [checkpoints, state, windows] = await Promise.all([
      this.prisma.gatewayLogCheckpoint.findMany({ where: { accountId } }),
      this.prisma.gatewayLogExplorerState.findUnique({ where: { accountId }, select: { cutoverMs: true } }),
      Promise.all(gatewayImportCategories.map(category => this.prisma.gatewayLogExplorerWindow.findFirst({
        where: { accountId, category, kind: { not: 'replay' }, status: 'SUCCESS' },
        orderBy: [{ endMs: 'desc' }, { finishedAt: 'desc' }], select: { finishedAt: true, endMs: true },
      }))),
    ]);
    const byCategory = new Map(checkpoints.map(checkpoint => [checkpoint.category, checkpoint]));
    return gatewayImportCategories.map((category, index) => {
      const checkpoint = byCategory.get(category);
      const window = windows[index];
      const latest = window && (!checkpoint || window.endMs >= BigInt(checkpoint.windowEnd.getTime())) ? window : null;
      return {
        category,
        lastSuccessfulFetchAt: latest?.finishedAt?.toISOString() ?? checkpoint?.lastSuccessfulFetchAt.toISOString() ?? null,
        windowEnd: latest ? new Date(Number(latest.endMs)).toISOString() : checkpoint?.windowEnd.toISOString() ?? null,
        ...(state && category !== 'sessions' ? { sourceChangedAt: new Date(Number(state.cutoverMs)).toISOString() } : {}),
      };
    });
  }

  async getSessionUsage(days?: string, until?: string, part?: string) {
    if (part !== undefined && part !== 'details') throw new BadRequestException('Choose session summary or details.');
    const accountId = await this.activityAccountId();
    const range = gatewayLogRange(days, until);
    return part === 'details' ? readSessionAnalytics(this.prisma, accountId, range) : readSessionUsage(this.prisma, accountId, range);
  }

  async getEventMetrics(category: string, query: GatewayLogQuery) {
    return readGatewayEventMetrics(this.prisma, await this.activityAccountId(), this.activityCategory(category),
      gatewayLogRange(query.days, query.until), gatewayLogFilters(query));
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
