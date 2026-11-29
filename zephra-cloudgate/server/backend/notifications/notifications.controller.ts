import { Controller, Get, Post, Body, UseGuards, Req } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequestResponse } from '../shared/types';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { MarkReadDto } from './dto/mark-read.dto';

@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get('unread')
  async getUnread(): Promise<RequestResponse<any[]>> {
    const items = await this.notificationsService.getUnread();
    return { success: true, result: items };
  }

  @Post('mark-read')
  async markRead(@Body() body: MarkReadDto): Promise<RequestResponse<void>> {
    await this.notificationsService.markRead(body.id);
    return { success: true };
  }

  @Post()
  async create(@Body() body: CreateNotificationDto): Promise<RequestResponse<any>> {
    const item = await this.notificationsService.create(body as any);
    return { success: true, result: item };
  }
}
