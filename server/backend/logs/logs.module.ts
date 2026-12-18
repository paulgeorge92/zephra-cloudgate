import { Module } from '@nestjs/common';
import { LogsService } from './logs.service';
import { LogsController } from './logs.controller';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { PrismaModule } from '../prisma.module';
import { CronModule } from '../cron/cron.module';
import { AnalyticsReadinessController, AnalyticsReferenceLabels } from '../analytics/analytics-readiness.controller';

@Module({
  imports: [CloudflareModule, PrismaModule, CronModule],
  controllers: [LogsController, AnalyticsReadinessController],
  providers: [LogsService, AnalyticsReferenceLabels],
})
export class LogsModule {}
