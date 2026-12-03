import { Controller, Get, Post, Put, Delete, Param, Body, Query } from '@nestjs/common';
import { ApplicationsService } from './applications.service';
import { Application, ApplicationAccessOption, ApplicationDeletionPreview, ApplicationPolicyOption, ConfirmApplicationDeletion, CreateApplicationData, RequestResponse, UpdateApplicationData } from '../shared/types';
import { ApplicationDeleteService } from './application-delete.service';
import { ApplicationEditService } from './application-edit.service';
import type { ApplicationRecovery } from '../shared/types';

@Controller('applications')
export class ApplicationsController {
  constructor(private applications: ApplicationsService, private deletion: ApplicationDeleteService, private edit: ApplicationEditService) {}

  @Get('recovery')
  async recovery(): Promise<RequestResponse<ApplicationRecovery | null>> {
    return { success: true, result: await this.edit.recoveryStatus() };
  }

  @Post('recovery/:id/retry')
  async retryRecovery(@Param('id') id: string): Promise<RequestResponse<{ id: string }>> {
    await this.edit.withApplicationChange(() => this.edit.rollback.retry(id), true);
    return { success: true, result: { id } };
  }

  @Get()
  async findAll(): Promise<RequestResponse<Application[]>> {
    const result = await this.applications.findAll();

    return {
      success: true,
      result,
      result_info: {
        page: 1,
        per_page: result.length,
        total_pages: 1,
        total_count: result.length,
        count: result.length
      }
    };
  }

  @Get('access-options')
  async accessOptions(): Promise<RequestResponse<ApplicationAccessOption[]>> {
    return { success: true, result: await this.applications.getAccessOptions() };
  }

  @Get('policy-options')
  async policyOptions(): Promise<RequestResponse<ApplicationPolicyOption[]>> {
    return { success: true, result: await this.applications.getPolicyOptions() };
  }

  @Get('login-method-options')
  async loginMethodOptions() {
    return { success: true, result: await this.applications.getLoginMethodOptions() };
  }

  @Get('access-options/:id/login-methods')
  async accessLoginMethods(@Param('id') id: string) {
    return { success: true, result: await this.applications.getAccessLoginMethods(id) };
  }

  @Get('access-options/:id/policies')
  async accessPolicySettings(@Param('id') id: string) {
    return { success: true, result: await this.applications.getAccessPolicySettings(id) };
  }

  @Get(':id')
  async findOne(@Param('id') id: string): Promise<RequestResponse<Application>> {
    const result = await this.applications.get(id);
    return { success: true, result: result };
  }

  @Post()
  async create(@Body() body: CreateApplicationData): Promise<RequestResponse<Application>> {
    const result = await this.applications.create(body);
    return { success: true, result: result };
  }

  @Put(':id')
  async update(@Param('id') id: string, @Body() body: UpdateApplicationData): Promise<RequestResponse<Application>> {
    const result = await this.applications.update(id, body);
    return { success: true, result: result };
  }

  @Delete(':id')
  async delete(@Param('id') id: string, @Body() input: ConfirmApplicationDeletion): Promise<RequestResponse<{ id: string }>> {
    const result = await this.deletion.delete(id, input);
    return { success: true, result: result };
  }

  @Get(':id/deletion-preview')
  async deletionPreview(@Param('id') id: string, @Query('deleteDedicatedTunnel') dedicated?: string): Promise<RequestResponse<ApplicationDeletionPreview>> {
    return { success: true, result: await this.deletion.preview(id, dedicated === 'true') };
  }
}
