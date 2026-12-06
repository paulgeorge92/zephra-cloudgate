import { Body, Controller, Get, Header, HttpCode, HttpStatus, Patch, Post, Query } from '@nestjs/common';
import { CronService } from '../cron/cron.service';
import { LogsService } from './logs.service';
import type { GatewayLogEventPage, GatewayLogImportStatus, GatewayLogInsights, GatewayLogRun, GatewayLogSchedule, RequestResponse } from '../shared/types';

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
  async getEvents(@Query('category') category: string, @Query('cursor') cursor?: string): Promise<RequestResponse<GatewayLogEventPage>> {
    return { success: true, result: await this.logsService.getEvents(category, cursor) };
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
