import { Module } from '@nestjs/common';
import { DevicesService } from './devices.service';
import { DevicesController } from './devices.controller';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { DeviceControlService } from './device-control.service';
import { DevicePostureService } from './device-posture.service';

@Module({
  imports: [CloudflareModule],
  controllers: [DevicesController],
  providers: [DevicesService, DeviceControlService, DevicePostureService],
  exports: [DevicesService],
})
export class DevicesModule {}
