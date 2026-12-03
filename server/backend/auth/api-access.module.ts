import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { SetupModule } from '../setup/setup.module';
import { AuthModule } from './auth.module';
import { JwtAuthGuard } from './jwt-auth.guard';

@Module({
  imports: [AuthModule, SetupModule],
  providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }],
})
export class ApiAccessModule {}
