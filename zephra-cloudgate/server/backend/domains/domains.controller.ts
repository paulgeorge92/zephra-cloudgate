import { Controller, Get } from '@nestjs/common';
import { DomainsService } from './domains.service';
import { RequestResponse } from '../shared/types';

@Controller('domains')
export class DomainsController {
  constructor(private readonly domainsService: DomainsService) {}

  @Get()
  async findAll(): Promise<RequestResponse<any>> {
    const result = await this.domainsService.findAll();
    return { ...result };
  }
}
