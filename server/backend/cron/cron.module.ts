import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CronService } from './cron.service';
import { GatewayDnsRankingJob } from './gateway-dns-ranking.job';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { PrismaModule } from '../prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [ConfigModule, CloudflareModule, PrismaModule, NotificationsModule],
  providers: [CronService, GatewayDnsRankingJob],
  exports: [CronService],
})
export class CronModule {}
