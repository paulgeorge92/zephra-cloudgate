import { Module } from '@nestjs/common';
import { R2Service } from './r2.service';
import { R2Controller } from './r2.controller';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { SetupModule } from '../setup/setup.module';
import { AuthModule } from '../auth/auth.module';
import { R2DownloadsService } from './r2-downloads.service';
import { R2MultipartService } from './r2-multipart.service';

@Module({
  imports: [CloudflareModule, SetupModule, AuthModule],
  controllers: [R2Controller],
  providers: [R2Service, R2DownloadsService, R2MultipartService]
})
export class R2Module {}
