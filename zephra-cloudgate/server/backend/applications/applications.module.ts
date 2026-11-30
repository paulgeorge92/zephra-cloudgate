import { Module } from '@nestjs/common';
import { ApplicationsService } from './applications.service';
import { ApplicationsController } from './applications.controller';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { PrismaModule } from '../prisma.module';
import { ApplicationEditService } from './application-edit.service';

@Module({
  imports: [PrismaModule, CloudflareModule],
  controllers: [ApplicationsController],
  providers: [ApplicationsService, ApplicationEditService],
})
export class ApplicationsModule {}
