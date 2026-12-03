import { Module } from '@nestjs/common';
import { PoliciesService } from './policies.service';
import { PoliciesController } from './policies.controller';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { MailModule } from '../mail/mail.module';

@Module({
  imports: [CloudflareModule, MailModule],
  controllers: [PoliciesController],
  providers: [PoliciesService],
})
export class PoliciesModule {}
