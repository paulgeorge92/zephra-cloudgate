import { Module } from '@nestjs/common';
import { ApplicationsService } from './applications.service';
import { ApplicationsController } from './applications.controller';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { PrismaModule } from '../prisma.module';
import { ApplicationEditService } from './application-edit.service';
import { ApplicationDeleteService } from './application-delete.service';
import { MailModule } from '../mail/mail.module';

@Module({
  imports: [PrismaModule, CloudflareModule, MailModule],
  controllers: [ApplicationsController],
  providers: [ApplicationsService, ApplicationEditService, ApplicationDeleteService],
  exports: [ApplicationEditService],
})
export class ApplicationsModule {}
