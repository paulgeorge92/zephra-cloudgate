import { Module } from '@nestjs/common';
import { SetupModule } from '../setup/setup.module';
import { UpdatesController } from './updates.controller';
import { UpdatesService } from './updates.service';

@Module({ imports: [SetupModule], controllers: [UpdatesController], providers: [UpdatesService] })
export class UpdatesModule {}
