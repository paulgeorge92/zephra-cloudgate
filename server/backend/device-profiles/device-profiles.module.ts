import { Module } from '@nestjs/common';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { DeviceProfilesController } from './device-profiles.controller';
import { DeviceProfilesService } from './device-profiles.service';

@Module({ imports: [CloudflareModule], controllers: [DeviceProfilesController], providers: [DeviceProfilesService] })
export class DeviceProfilesModule {}
