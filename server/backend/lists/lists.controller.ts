import { Controller, Get, Post, Patch, Delete, Param, Body } from '@nestjs/common';
import { ListsService } from './lists.service';
import { RequestResponse } from '../shared/types';
import type { ConfirmResourceDeletion, ResourceDeletionPreview, ReusableList, ReusableListChangePreview } from '../shared/types';

@Controller('lists')
export class ListsController {
  constructor(private readonly listsService: ListsService) {}

  @Get()
  async findAll(): Promise<RequestResponse<ReusableList[]>> {
    const res = await this.listsService.findAll();
    return res;
  }

  @Post()
  async create(@Body() body: unknown): Promise<RequestResponse<ReusableList>> {
    const result = await this.listsService.create(body);
    return { success: true, result: result };
  }

  @Get(':id')
  async findOne(@Param('id') id: string): Promise<RequestResponse<ReusableList>> {
    return { success: true, result: await this.listsService.findOne(id) };
  }

  @Post(':id/change-preview')
  async changePreview(@Param('id') id: string, @Body() body: unknown): Promise<RequestResponse<ReusableListChangePreview>> {
    return { success: true, result: await this.listsService.previewUpdate(id, body) };
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: unknown): Promise<RequestResponse<ReusableList>> {
    return { success: true, result: await this.listsService.update(id, body) };
  }

  @Post(':id')
  async updateDetails(@Param('id') id: string, @Body() body: unknown): Promise<RequestResponse<ReusableList>> {
    return { success: true, result: await this.listsService.updateDetails(id, body) };
  }

  @Get(':id/deletion-preview')
  async deletionPreview(@Param('id') id: string): Promise<RequestResponse<ResourceDeletionPreview>> {
    return { success: true, result: await this.listsService.deletionPreview(id) };
  }

  @Delete(':id')
  async delete(@Param('id') id: string, @Body() input: ConfirmResourceDeletion): Promise<RequestResponse<null>> {
    await this.listsService.delete(id, input);
    return { success: true, result: null };
  }
}
