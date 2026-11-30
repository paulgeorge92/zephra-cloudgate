import { Controller, Get, Post, Body, UseInterceptors, UploadedFile } from '@nestjs/common';
import { SetupService } from './setup.service';
import { ApiAccess } from '../auth/api-access.decorator';
import { FileInterceptor } from '@nestjs/platform-express';
import { SERVER_LOGO_MAX_BYTES } from '../shared/server-branding';
import { CloudflareConfigData, SmtpConfigData, ServerProfile, ServerLogoUploadResult, RequestResponse, SetupStatus, SetupVerificationResult } from '../shared/types';

@Controller('setup')
export class SetupController {
  constructor(private setupService: SetupService) {}

  @ApiAccess('public')
  @Get('status')
  async getStatus(): Promise<RequestResponse<SetupStatus>> {
    const result = await this.setupService.getSetupStatus();
    return { success: true, result: result };
  }

  @ApiAccess('setup')
  @Post('cloudflare')
  async saveCloudflare(@Body() body: CloudflareConfigData): Promise<RequestResponse<void>> {
    await this.setupService.saveCloudflareConfig(body);
    return { success: true, result: undefined };
  }

  @ApiAccess('setup')
  @Post('smtp')
  async saveSmtp(@Body() body: SmtpConfigData): Promise<RequestResponse<void>> {
    await this.setupService.saveSmtpConfig(body);
    return { success: true, result: undefined };
  }

  @ApiAccess('setup')
  @Post('server')
  async saveServer(@Body() body: unknown): Promise<RequestResponse<ServerProfile>> {
    const result = await this.setupService.saveServerProfile(body);
    return { success: true, result };
  }

  @ApiAccess('setup')
  @Post('verify')
  async verify(): Promise<RequestResponse<SetupVerificationResult>> {
    return await this.setupService.verifySetup();
  }

  @ApiAccess('setup')
  @Post('complete')
  async completeSetup(): Promise<RequestResponse<SetupVerificationResult>> {
    return this.setupService.completeSetup();
  }

  @Post('reset')
  async reset(): Promise<RequestResponse<void>> {
    const resetStatus = await this.setupService.resetDatabase();
    return { success: resetStatus, result: undefined };
  }

  @ApiAccess('setup')
  @Post('upload-logo')
  @UseInterceptors(FileInterceptor('file', {
    limits: { fileSize: SERVER_LOGO_MAX_BYTES + 1, files: 1, fields: 1, fieldSize: 32 * 1024 },
  }))
  async uploadLogo(@UploadedFile() file: { buffer: Buffer } | undefined, @Body('profile') profile: unknown): Promise<RequestResponse<ServerLogoUploadResult>> {
    const result = await this.setupService.saveServerLogo(file?.buffer, profile);
    return { success: true, result };
  }

  @Get('cloudflare')
  async getCloudflareConfig(): Promise<RequestResponse<CloudflareConfigData>> {
    const result = await this.setupService.getCloudflareConfig();
    return { success: true, result: result as CloudflareConfigData };
  }

  @Get('smtp')
  async getSmtpConfig(): Promise<RequestResponse<SmtpConfigData>> {
    const result = await this.setupService.getSmtpConfig();
    return { success: true, result: result as SmtpConfigData };
  }

  @ApiAccess('public')
  @Get('server')
  async getServerProfile(): Promise<RequestResponse<ServerProfile>> {
    const result = await this.setupService.getServerProfile();
    return { success: true, result };
  }
}
