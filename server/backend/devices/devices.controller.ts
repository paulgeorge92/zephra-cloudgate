import { BadRequestException, Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { DevicesService } from './devices.service';
import type { DeviceDetail, DeviceHistory, DeviceInventoryResponse, DeviceRegistration, DeviceSyntheticTest, DeviceTelemetry, RequestResponse } from '../shared/types';
import type { CloudflareDevicePostureRule } from '../cloudflare/cloudflare.types';

@Controller('devices')
export class DevicesController {
  constructor(private readonly devicesService: DevicesService) {}

  @Get()
  findAll(@Query('search') search?: string, @Query('cursor') cursor?: string): Promise<DeviceInventoryResponse> {
    if ((search !== undefined && (typeof search !== 'string' || search.length > 200)) ||
      (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 4096))) {
      throw new BadRequestException('Invalid device search or page cursor.');
    }
    return this.devicesService.findAll(search?.trim() || undefined, cursor || undefined);
  }

  @Get('posture')
  async getPostureRules(): Promise<RequestResponse<CloudflareDevicePostureRule[]>> {
    const res = await this.devicesService.getPostureRules();
    return { result: res.result, success: res.success, message: res.messages.join(', ') };
  }

  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string): Promise<RequestResponse<DeviceDetail>> {
    return { success: true, result: await this.devicesService.findOne(id.toLowerCase()) };
  }

  @Get(':id/telemetry')
  async getTelemetry(@Param('id', ParseUUIDPipe) id: string): Promise<RequestResponse<DeviceTelemetry>> {
    return { success: true, result: await this.devicesService.getTelemetry(id.toLowerCase()) };
  }

  @Get(':id/registrations')
  async getRegistrations(@Param('id', ParseUUIDPipe) id: string): Promise<RequestResponse<DeviceRegistration[]>> {
    return { success: true, result: await this.devicesService.getRegistrations(id.toLowerCase()) };
  }

  @Get(':id/history')
  async getHistory(@Param('id', ParseUUIDPipe) id: string): Promise<RequestResponse<DeviceHistory>> {
    return { success: true, result: await this.devicesService.getHistory(id.toLowerCase()) };
  }

  @Get(':id/synthetic-tests')
  async getSyntheticTests(@Param('id', ParseUUIDPipe) id: string): Promise<RequestResponse<DeviceSyntheticTest[]>> {
    return { success: true, result: await this.devicesService.getSyntheticTests(id.toLowerCase()) };
  }
}
