import { Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { MailModule } from '../mail/mail.module';
import { PrismaModule } from '../prisma.module';
import { SetupModule } from '../setup/setup.module';
import { GatewayNotificationService } from './gateway-notification.service';
import { TelegramController } from './telegram.controller';
import { TelegramService } from './telegram.service';

@Module({
  imports: [CloudflareModule, MailModule, PrismaModule, SetupModule],
  controllers: [NotificationsController, TelegramController],
  providers: [NotificationsService, GatewayNotificationService, TelegramService],
  exports: [NotificationsService, GatewayNotificationService],
})
export class NotificationsModule {}
