import { Body, Controller, Get, Header, Headers, HttpCode, Post, Query } from '@nestjs/common';
import { ApiAccess } from '../auth/api-access.decorator';
import type { AppUpdateJob, AppUpdateStatus, RequestResponse } from '../shared/types';
import { UpdatesService } from './updates.service';

@Controller('updates')
export class UpdatesController {
  constructor(private readonly service: UpdatesService) {}

  @Get('status')
  @Header('Cache-Control', 'no-store')
  async status(@Query('refresh') refresh?: string): Promise<RequestResponse<AppUpdateStatus>> {
    return { success: true, result: await this.service.status(refresh === '1') };
  }

  @Post('install')
  @HttpCode(202)
  async install(@Body('version') version: unknown): Promise<RequestResponse<AppUpdateJob>> {
    return { success: true, result: await this.service.start(version) };
  }

  @Get('health')
  @ApiAccess('public')
  @Header('Cache-Control', 'no-store')
  async health(@Headers('x-cloudgate-update-proof') proof?: string): Promise<RequestResponse<{ version: string }>> {
    return { success: true, result: await this.service.health(proof) };
  }
}
