import { Body, Controller, Delete, Get, Header, Patch, Post } from '@nestjs/common';
import { ApiAccess } from '../auth/api-access.decorator';
import type { RequestResponse, TelegramSettings } from '../shared/types';
import { TelegramService } from './telegram.service';

@Controller('notifications/telegram')
export class TelegramController {
  constructor(private readonly telegram: TelegramService) {}

  @Get()
  @ApiAccess('setup')
  @Header('Cache-Control', 'no-store')
  async settings(): Promise<RequestResponse<TelegramSettings>> {
    return { success: true, result: await this.telegram.settings() };
  }

  @Patch()
  @ApiAccess('setup')
  async save(@Body() draft: unknown): Promise<RequestResponse<TelegramSettings>> {
    return { success: true, result: await this.telegram.save(draft) };
  }

  @Post('test')
  @ApiAccess('setup')
  async test(@Body() draft: unknown): Promise<RequestResponse<void>> {
    await this.telegram.test(draft);
    return { success: true };
  }

  @Delete()
  @ApiAccess('setup')
  async remove(): Promise<RequestResponse<TelegramSettings>> {
    return { success: true, result: await this.telegram.remove() };
  }
}
