import { Injectable } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';

@Injectable()
export class ImportService {
  constructor(private readonly cloudflareService: CloudflareService) {}

  async importData() {
    return this.cloudflareService.importData();
  }
}
