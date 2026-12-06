import { Module } from '@nestjs/common';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { PrismaModule } from '../prisma.module';
import { SetupModule } from '../setup/setup.module';
import { AccessGrantMailService } from './access-grant-mail.service';
import { AccessGrantsService } from './access-grants.service';
import { MailController } from './mail.controller';
import { SmtpService } from './smtp.service';

@Module({
  imports: [CloudflareModule, PrismaModule, SetupModule],
  controllers: [MailController],
  providers: [SmtpService, AccessGrantsService, AccessGrantMailService],
  exports: [AccessGrantsService, SmtpService],
})
export class MailModule {}
