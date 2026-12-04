import { Controller, Get, Post, Patch, Body, Delete, Param } from '@nestjs/common';
import { DnsService } from './dns.service';
import type { ApplicationDnsChange, ApplicationDnsLookup, CreateApplicationDns, DeleteApplicationDns, RequestResponse, UpdateApplicationDns } from '../shared/types';

@Controller('dns')
export class DnsController {
  constructor(private readonly dnsService: DnsService) {}

  @Get('application/:applicationId')
  async lookup(@Param('applicationId') applicationId: string): Promise<RequestResponse<ApplicationDnsLookup>> {
    return { success: true, result: await this.dnsService.lookup(applicationId) };
  }

  @Post()
  async create(@Body() body: CreateApplicationDns): Promise<RequestResponse<ApplicationDnsChange>> {
    return { success: true, result: await this.dnsService.create(body) };
  }

  @Patch()
  async update(@Body() body: UpdateApplicationDns): Promise<RequestResponse<ApplicationDnsChange>> {
    return { success: true, result: await this.dnsService.update(body) };
  }

  @Delete()
  async delete(@Body() body: DeleteApplicationDns): Promise<RequestResponse<ApplicationDnsChange>> {
    return { success: true, result: await this.dnsService.delete(body) };
  }
}
