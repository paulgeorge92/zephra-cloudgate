import { Module } from '@nestjs/common';
import { CloudflareService } from './cloudflare.service';
import { CloudflareController } from './cloudflare.controller';
import { PrismaModule } from '../prisma.module';
import { ReferenceDeletionService } from './reference-deletion.service';

@Module({
  imports: [PrismaModule],
  controllers: [CloudflareController],
  providers: [CloudflareService, ReferenceDeletionService],
  exports: [CloudflareService, ReferenceDeletionService],
})
export class CloudflareModule {}
