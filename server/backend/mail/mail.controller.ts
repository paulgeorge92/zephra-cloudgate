import { BadRequestException, Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import type { AccessGrantEmailHistory, RequestResponse, SmtpConfigData, User } from '../shared/types';
import { AccessGrantMailService } from './access-grant-mail.service';
import { SmtpService } from './smtp.service';

@Controller('mail')
export class MailController {
  constructor(private readonly smtp: SmtpService, private readonly accessMail: AccessGrantMailService) {}

  @Post('test')
  async test(@Req() request: { user: User }, @Body() draft: SmtpConfigData): Promise<RequestResponse<{ recipient: string }>> {
    const recipient = request.user.email;
    await this.smtp.test(recipient, draft);
    return { success: true, result: { recipient } };
  }

  @Get('access-grants')
  async history(@Query('page') page = '1'): Promise<RequestResponse<AccessGrantEmailHistory>> {
    const value = Number(page);
    if (typeof page !== 'string' || !/^\d+$/.test(page) || !Number.isSafeInteger(value) || value < 1 || value > 100000) {
      throw new BadRequestException('Enter a valid delivery history page.');
    }
    return { success: true, result: await this.accessMail.history(value) };
  }

  @Post('access-grants/:id/retry')
  async retry(@Param('id') id: string, @Body('confirmUncertain') confirmUncertain?: boolean): Promise<RequestResponse<{ id: string }>> {
    return { success: true, result: await this.accessMail.retry(id, confirmUncertain === true) };
  }
}
