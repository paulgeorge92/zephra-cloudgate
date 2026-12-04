import { Injectable } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { CloudflareResponse } from '../cloudflare/cloudflare.types';
import { ReusableList } from '../shared/types';
import type { ConfirmResourceDeletion } from '../shared/types';
import { ReferenceDeletionService } from '../cloudflare/reference-deletion.service';

@Injectable()
export class ListsService {
  constructor(private readonly cloudflare: CloudflareService, private readonly deletion: ReferenceDeletionService) {}

  async findAll(): Promise<CloudflareResponse<ReusableList[]>> {
    return this.cloudflare.getGatewayLists();
  }

  async findOne(id: string): Promise<CloudflareResponse<ReusableList>> {
    return this.cloudflare.getGatewayList(id);
  }

  async create(data: any): Promise<CloudflareResponse<ReusableList>> {
    return this.cloudflare.createGatewayList(data);
  }

  async update(id: string, data: any): Promise<CloudflareResponse<ReusableList>> {
    return this.cloudflare.updateGatewayList(id, data);
  }

  async updateDetails(id: string, data: any) {
    return this.cloudflare.updateGatewayListDetails(id, data);
  }

  deletionPreview(id: string) { return this.deletion.preview('list', id); }

  delete(id: string, confirmation: ConfirmResourceDeletion) { return this.deletion.delete('list', id, confirmation); }
}
