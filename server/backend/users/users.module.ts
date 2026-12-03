import { Module } from '@nestjs/common';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { UserDeletionService } from './user-deletion.service';
import { CloudflareModule } from '../cloudflare/cloudflare.module';

@Module({
  imports: [CloudflareModule],
  controllers: [UsersController],
  providers: [UsersService, UserDeletionService],
})
export class UsersModule {}
