import { Body, Controller, Get, Header, Patch } from '@nestjs/common';
import type { RequestResponse, ServiceAlertSettings } from '../shared/types';
import { ServiceMonitorService } from './service-monitor.service';

@Controller('notifications/service-alerts')
export class ServiceAlertsController {
  constructor(private readonly monitor: ServiceMonitorService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async settings(): Promise<RequestResponse<ServiceAlertSettings>> {
    return { success: true, result: await this.monitor.settings() };
  }

  @Patch()
  @Header('Cache-Control', 'no-store')
  async save(@Body() value: unknown): Promise<RequestResponse<ServiceAlertSettings>> {
    return { success: true, result: await this.monitor.save(value) };
  }
}
