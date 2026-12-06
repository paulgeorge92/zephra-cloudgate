import { Body, Controller, Delete, Get, Param, Patch, Post, Put } from '@nestjs/common';
import type { RequestResponse } from '../shared/types';
import { DeviceProfilesService } from './device-profiles.service';

@Controller('device-profiles')
export class DeviceProfilesController {
  constructor(private readonly profiles: DeviceProfilesService) {}

  @Get()
  async list() { return success(await this.profiles.list()); }

  @Get(':id')
  async findOne(@Param('id') id: string) { return success(await this.profiles.findOne(id)); }

  @Post()
  async create(@Body() body: unknown) { return success(await this.profiles.create(body)); }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: unknown) { return success(await this.profiles.update(id, body)); }

  @Get(':id/registrations')
  async registrations(@Param('id') id: string) { return success(await this.profiles.getRegistrations(id)); }

  @Get(':id/routing')
  async routing(@Param('id') id: string) { return success(await this.profiles.getRouting(id)); }

  @Put(':id/split-tunnels')
  async updateRoutes(@Param('id') id: string, @Body() body: unknown) { return success(await this.profiles.updateRouting(id, body)); }

  @Put(':id/fallback-domains')
  async updateFallback(@Param('id') id: string, @Body() body: unknown) { return success(await this.profiles.updateFallback(id, body)); }

  @Get(':id/deletion-preview')
  async preview(@Param('id') id: string) { return success(await this.profiles.previewDeletion(id)); }

  @Delete(':id')
  async remove(@Param('id') id: string, @Body() body: unknown) { return success(await this.profiles.remove(id, body)); }
}

function success<T>(result: T): RequestResponse<T> { return { success: true, result }; }
