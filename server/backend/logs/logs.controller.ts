import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Patch, Post, Query, StreamableFile } from '@nestjs/common';
import { CronService } from '../cron/cron.service';
import { AnalyticsService } from '../analytics/analytics.service';
import { queryBackgroundAnalytics, type AnalyticsQuery } from '../analytics/analytics-query';
import { queryExactBackgroundAnalytics } from '../analytics/analytics-exact-query';
import { PrismaService } from '../prisma.service';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { LogsService, type GatewayLogQuery } from './logs.service';
import type {
  GatewayLogAnalytics, GatewayLogEventDetail, GatewayLogEventPage, GatewayLogGroupPage, GatewayLogHistoryPage, GatewayLogImportStatus, GatewayLogInsights,
  GatewayLogLabels, GatewayLogManualRangeLimits, GatewayLogRun, GatewayLogSchedule, GatewayLogTotals, GatewaySessionUsage, RequestResponse,
} from '../shared/types';

@Controller('logs')
export class LogsController {
  constructor(private readonly logsService: LogsService, private readonly cron: CronService,
    private readonly analytics: AnalyticsService, private readonly prisma: PrismaService,
    private readonly cloudflare: CloudflareService) {}

  @Get('background-analytics')
  @Header('Cache-Control', 'no-store')
  async backgroundAnalytics(@Query() query: AnalyticsQuery) {
    const accountId = (await this.cloudflare.getConfiguredAccountId()).trim().toLowerCase();
    return { success: true, result: await queryBackgroundAnalytics(this.prisma, accountId, query) };
  }

  @Get('background-analytics/exact')
  @Header('Cache-Control', 'no-store')
  async exactBackgroundAnalytics(@Query() query: AnalyticsQuery & { startAt?: string; endAt?: string }) {
    const accountId = (await this.cloudflare.getConfiguredAccountId()).trim().toLowerCase();
    return { success: true, result: await queryExactBackgroundAnalytics(this.prisma, accountId, query) };
  }

  @Get('analytics-status')
  async analyticsStatus() {
    return { success: true, result: await this.analytics.status() };
  }

  @Get('analytics-observations')
  async analyticsObservations() { return { success: true, result: await this.analytics.observations() }; }

  @Post('analytics-rebuild')
  @HttpCode(HttpStatus.ACCEPTED)
  async analyticsRebuild(@Body('start') start: string, @Body('end') end: string) {
    return { success: true, result: await this.analytics.enqueue(start, end) };
  }

  @Post('analytics-run')
  @HttpCode(HttpStatus.ACCEPTED)
  async analyticsRun() {
    return { success: true, result: await this.analytics.runIncremental() };
  }

  @Post('analytics-pause')
  async analyticsPause() { return { success: true, result: await this.analytics.setPaused(true) }; }

  @Post('analytics-resume')
  async analyticsResume() { return { success: true, result: await this.analytics.setPaused(false) }; }

  @Get('schedule')
  getSchedule(): RequestResponse<GatewayLogSchedule> {
    return { success: true, result: this.cron.getSchedule() };
  }

  @Patch('schedule')
  async saveSchedule(@Body('expression') expression: unknown): Promise<RequestResponse<GatewayLogSchedule>> {
    return { success: true, result: await this.cron.saveSchedule(expression) };
  }

  @Get('import-run')
  async getRunStatus(): Promise<RequestResponse<GatewayLogRun | null>> {
    return { success: true, result: await this.cron.getRunStatus() };
  }

  @Post('import-run')
  @HttpCode(HttpStatus.ACCEPTED)
  async startRun(@Body() range?: unknown): Promise<RequestResponse<{ started: boolean; run: GatewayLogRun | null }>> {
    const selection = range && typeof range === 'object' && !Array.isArray(range) && !Object.keys(range).length ? undefined : range;
    return { success: true, result: await this.cron.startManualImport(selection) };
  }

  @Get('import-range-limits')
  getImportRangeLimits(): RequestResponse<GatewayLogManualRangeLimits> {
    return { success: true, result: this.cron.getManualImportRangeLimits() };
  }

  @Post('import-run/:id/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  async cancelRun(@Param('id') id: string): Promise<RequestResponse<GatewayLogRun>> {
    return { success: true, result: await this.cron.cancelImport(id) };
  }

  @Get('import-status')
  async getImportStatus(): Promise<RequestResponse<GatewayLogImportStatus[]>> {
    return { success: true, result: await this.logsService.getImportStatus() };
  }

  @Get('events')
  @Header('Cache-Control', 'no-store')
  async getEvents(
    @Query('category') category: string, @Query() query: GatewayLogQuery,
  ): Promise<RequestResponse<GatewayLogEventPage>> {
    return { success: true, result: await this.logsService.getEvents(category, query.cursor, query.days, query.until, query) };
  }

  @Get('groups')
  @Header('Cache-Control', 'no-store')
  async getGroups(@Query('category') category: string, @Query() query: GatewayLogQuery): Promise<RequestResponse<GatewayLogGroupPage>> {
    return { success: true, result: await this.logsService.getGroups(category, query) };
  }

  @Get('export')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async exportEvents(@Query('category') category: string, @Query() query: GatewayLogQuery) {
    const { filename, data } = await this.logsService.exportEvents(category, query);
    return new StreamableFile(data, { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${filename}"` });
  }

  @Get('import-history')
  @Header('Cache-Control', 'no-store')
  async getHistory(@Query('cursor') cursor?: string): Promise<RequestResponse<GatewayLogHistoryPage>> {
    const active = await this.cron.getRunStatus();
    return { success: true, result: await this.logsService.getImportHistory(cursor, active?.status === 'running' ? active.id : undefined) };
  }

  @Get('events/:id')
  @Header('Cache-Control', 'no-store')
  async getEventDetail(@Param('id') id: string, @Query('category') category: string): Promise<RequestResponse<GatewayLogEventDetail>> {
    return { success: true, result: await this.logsService.getEventDetail(category, id) };
  }

  @Get('analytics')
  @Header('Cache-Control', 'no-store')
  @Header('Cache-Control', 'no-store')
  async getAnalytics(
    @Query('view') view: string, @Query() query: GatewayLogQuery,
  ): Promise<RequestResponse<GatewayLogAnalytics>> {
    return { success: true, result: await this.logsService.getAnalytics(view, query.days, query.until, query) };
  }

  @Get('totals')
  @Header('Cache-Control', 'no-store')
  async getTotals(@Query() query: GatewayLogQuery): Promise<RequestResponse<GatewayLogTotals>> {
    return { success: true, result: await this.logsService.getTotals(query) };
  }

  @Get('labels')
  @Header('Cache-Control', 'no-store')
  async getLabels(): Promise<RequestResponse<GatewayLogLabels>> {
    return { success: true, result: await this.logsService.getLabels() };
  }

  @Get('session-usage')
  @Header('Cache-Control', 'no-store')
  async getSessionUsage(@Query('days') days?: string, @Query('until') until?: string, @Query('part') part?: string): Promise<RequestResponse<GatewaySessionUsage>> {
    return { success: true, result: await this.logsService.getSessionUsage(days, until, part) };
  }

  @Get('dataset-metrics')
  @Header('Cache-Control', 'no-store')
  async getEventMetrics(@Query('category') category: string, @Query() query: GatewayLogQuery) {
    return { success: true, result: await this.logsService.getEventMetrics(category, query) };
  }

  @Get('insights')
  @Header('Cache-Control', 'no-store')
  async getInsights(@Query('cursor') cursor?: string): Promise<RequestResponse<GatewayLogInsights>> {
    return { success: true, result: await this.logsService.getInsights(cursor) };
  }

  @Get('dns')
  async getDNSLogs(@Query('query') query: string): Promise<RequestResponse<any>> {
    const result = await this.logsService.getDNSLogs(query);
    return { success: result.success, result: result };
  }

  @Get('network')
  async getNetworkLogs(@Query('query') query: string): Promise<RequestResponse<any>> {
    const result = await this.logsService.getNetworkLogs(query);
    return { success: result.success, result: result };
  }

  @Get('http')
  async getHTTPLogs(@Query('query') query: string): Promise<RequestResponse<any>> {
    const result = await this.logsService.getHTTPLogs(query);
    return { success: result.success, result: result };
  }
}
