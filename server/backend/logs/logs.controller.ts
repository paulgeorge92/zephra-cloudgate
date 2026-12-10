import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Patch, Post, Query, StreamableFile } from '@nestjs/common';
import { CronService } from '../cron/cron.service';
import { LogsService, type GatewayLogQuery } from './logs.service';
import type {
  GatewayLogAnalytics, GatewayLogEventDetail, GatewayLogEventPage, GatewayLogGroupPage, GatewayLogHistoryPage, GatewayLogImportStatus, GatewayLogInsights,
  GatewayLogLabels, GatewayLogRun, GatewayLogSchedule, GatewayLogTotals, GatewaySessionUsage, RequestResponse,
} from '../shared/types';

@Controller('logs')
export class LogsController {
  constructor(private readonly logsService: LogsService, private readonly cron: CronService) {}

  @Get('schedule')
  getSchedule(): RequestResponse<GatewayLogSchedule> {
    return { success: true, result: this.cron.getSchedule() };
  }

  @Patch('schedule')
  async saveSchedule(@Body('expression') expression: unknown): Promise<RequestResponse<GatewayLogSchedule>> {
    return { success: true, result: await this.cron.saveSchedule(expression) };
  }

  @Get('import-run')
  getRunStatus(): RequestResponse<GatewayLogRun | null> {
    return { success: true, result: this.cron.getRunStatus() };
  }

  @Post('import-run')
  @HttpCode(HttpStatus.ACCEPTED)
  startRun(): RequestResponse<{ started: boolean; run: GatewayLogRun | null }> {
    return { success: true, result: this.cron.startManualImport() };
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
    const active = this.cron.getRunStatus();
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
