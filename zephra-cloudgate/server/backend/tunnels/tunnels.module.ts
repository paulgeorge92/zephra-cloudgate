import { Module } from '@nestjs/common';
import { TunnelsService } from './tunnels.service';
import { TunnelsController } from './tunnels.controller';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { TunnelHostnamesService } from './tunnel-hostnames.service';

@Module({
  imports: [CloudflareModule],
  controllers: [TunnelsController],
  providers: [TunnelsService, TunnelHostnamesService],
})
export class TunnelsModule {}
