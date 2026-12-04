import { Module } from '@nestjs/common';
import { DnsService } from './dns.service';
import { DnsController } from './dns.controller';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { ApplicationsModule } from '../applications/applications.module';
import { PrismaModule } from '../prisma.module';

@Module({
  imports: [ApplicationsModule, CloudflareModule, PrismaModule],
  controllers: [DnsController],
  providers: [DnsService],
  exports: [DnsService],
})
export class DnsModule {}
