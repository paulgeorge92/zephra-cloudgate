import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { CronService } from '../cron/cron.service';
import { LogsService } from './logs.service';
import type {
  GatewayLogAnalytics, GatewayLogEventDetail, GatewayLogEventPage, GatewayLogImportStatus, GatewayLogInsights,
  GatewayLogLabels, GatewayLogRun, GatewayLogSchedule, RequestResponse,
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
    @Query('category') category: string, @Query('cursor') cursor?: string, @Query('days') days?: string, @Query('until') until?: string,
  ): Promise<RequestResponse<GatewayLogEventPage>> {
    return { success: true, result: await this.logsService.getEvents(category, cursor, days, until) };
  }

  @Get('events/:id')
  @Header('Cache-Control', 'no-store')
  async getEventDetail(@Param('id') id: string, @Query('category') category: string): Promise<RequestResponse<GatewayLogEventDetail>> {
    return { success: true, result: await this.logsService.getEventDetail(category, id) };
  }

  @Get('analytics')
  @Header('Cache-Control', 'no-store')
  async getAnalytics(
    @Query('view') view: string, @Query('days') days?: string, @Query('until') until?: string,
  ): Promise<RequestResponse<GatewayLogAnalytics>> {
    return { success: true, result: await this.logsService.getAnalytics(view, days, until) };
  }

  @Get('labels')
  @Header('Cache-Control', 'no-store')
  async getLabels(): Promise<RequestResponse<GatewayLogLabels>> {
    return { success: true, result: await this.logsService.getLabels() };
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
