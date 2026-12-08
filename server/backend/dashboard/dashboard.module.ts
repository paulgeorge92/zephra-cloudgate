import { Module } from '@nestjs/common';
import { DashboardService } from './dashboard.service';
import { DashboardController } from './dashboard.controller';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { WeatherService } from './weather.service';

@Module({
  imports: [CloudflareModule],
  controllers: [DashboardController],
  providers: [DashboardService, WeatherService],
})
export class DashboardModule {}
