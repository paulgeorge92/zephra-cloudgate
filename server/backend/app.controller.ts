import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service';
import { ApiAccess } from './auth/api-access.decorator';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @ApiAccess('public')
  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
