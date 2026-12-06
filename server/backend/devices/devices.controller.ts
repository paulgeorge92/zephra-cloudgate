import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { DevicesService } from './devices.service';
import { DeviceControlService, validTagFilter } from './device-control.service';
import { DevicePostureService } from './device-posture.service';
import type { DeviceAssignmentRequest, DeviceDetail, DeviceHistory, DeviceInventoryResponse, DevicePostureChanges, DeviceRegistration, DeviceSyntheticTest, DeviceTagChanges, DeviceTelemetry, RequestResponse } from '../shared/types';
import type { CloudflareDevicePostureRule } from '../cloudflare/cloudflare.types';

@Controller('devices')
export class DevicesController {
  constructor(
    private readonly devicesService: DevicesService,
    private readonly control: DeviceControlService,
    private readonly posture: DevicePostureService,
  ) {}

  @Get()
  findAll(@Query('search') search?: string, @Query('cursor') cursor?: string, @Query('tag') tag?: string): Promise<DeviceInventoryResponse> {
    if ((search !== undefined && (typeof search !== 'string' || search.length > 200)) ||
      (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 4096))) {
      throw new BadRequestException('Invalid device search or page cursor.');
    }
    if (tag !== undefined && (typeof tag !== 'string' || !validTagFilter(tag))) {
      throw new BadRequestException('Enter a device tag in key:value format.');
    }
    return this.devicesService.findAll(search?.trim() || undefined, cursor || undefined, tag);
  }

  @Get('posture')
  async getPostureRules(): Promise<RequestResponse<CloudflareDevicePostureRule[]>> {
    const res = await this.devicesService.getPostureRules();
    return { result: res.result, success: res.success, message: res.messages.join(', ') };
  }

  @Get('posture/:id')
  async getPosture(@Param('id', ParseUUIDPipe) id: string) {
    return { success: true, result: await this.posture.get(id.toLowerCase()) };
  }

  @Post('posture/:id/review')
  async reviewPosture(@Param('id', ParseUUIDPipe) id: string, @Body() input?: { revision: string; changes: DevicePostureChanges }) {
    return { success: true, result: await this.posture.preview(id.toLowerCase(), input?.revision, input?.changes) };
  }

  @Patch('posture/:id')
  async editPosture(@Param('id', ParseUUIDPipe) id: string, @Body() input?: { revision: string; changes: DevicePostureChanges; confirmation: string }) {
    return { success: true, result: await this.posture.update(id.toLowerCase(), input?.revision, input?.changes, input?.confirmation) };
  }

  @Patch(':id/tags')
  async editTags(@Param('id', ParseUUIDPipe) id: string, @Body() input?: DeviceTagChanges) {
    return { success: true, result: await this.control.updateTags(id.toLowerCase(), input) };
  }

  @Post(':id/profile-assignment/review')
  async reviewAssignment(@Param('id', ParseUUIDPipe) id: string, @Body() input?: DeviceAssignmentRequest) {
    return { success: true, result: await this.control.previewAssignment(id.toLowerCase(), input) };
  }

  @Patch(':id/profile-assignment')
  async assignProfile(@Param('id', ParseUUIDPipe) id: string, @Body() input?: DeviceAssignmentRequest & { confirmation: string }) {
    return { success: true, result: await this.control.assign(id.toLowerCase(), input) };
  }

  @Get(':id/registrations/:registrationId/revocation')
  async reviewRevocation(@Param('id', ParseUUIDPipe) id: string, @Param('registrationId', ParseUUIDPipe) registrationId: string) {
    return { success: true, result: await this.control.previewRevocation(id.toLowerCase(), registrationId.toLowerCase()) };
  }

  @Post(':id/registrations/:registrationId/revocation')
  async revokeRegistration(@Param('id', ParseUUIDPipe) id: string, @Param('registrationId', ParseUUIDPipe) registrationId: string, @Body() input?: { confirmation: string }) {
    return { success: true, result: await this.control.revoke(id.toLowerCase(), registrationId.toLowerCase(), input?.confirmation) };
  }

  @Get(':id/actions/:action')
  async reviewDeviceAction(@Param('id', ParseUUIDPipe) id: string, @Param('action') action: string) {
    return { success: true, result: await this.control.previewDeviceAction(id.toLowerCase(), action) };
  }

  @Post(':id/actions/:action')
  async applyDeviceAction(@Param('id', ParseUUIDPipe) id: string, @Param('action') action: string, @Body() input?: { confirmation: string }) {
    return { success: true, result: await this.control.applyDeviceAction(id.toLowerCase(), action, input?.confirmation) };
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
