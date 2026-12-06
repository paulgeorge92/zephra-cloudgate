import { Controller, Get, Query } from '@nestjs/common';
import { LogsService } from './logs.service';
import type { GatewayLogImportStatus, RequestResponse } from '../shared/types';

@Controller('logs')
export class LogsController {
  constructor(private readonly logsService: LogsService) {}

  @Get('import-status')
  async getImportStatus(): Promise<RequestResponse<GatewayLogImportStatus[]>> {
    return { success: true, result: await this.logsService.getImportStatus() };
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
