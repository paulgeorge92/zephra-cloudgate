import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { UserDeletionService } from './user-deletion.service';
import { ConfirmUserDeletion, CreateUserData, RequestResponse, UpdateUserData, User, UserDeletionPreview } from '../shared/types';

@Controller('users')
export class UsersController {
  constructor(private users: UsersService, private deletion: UserDeletionService) {}

  @Get()
  async findAll(@Query('page') page?: number, @Query('per_page') per_page?: number): Promise<RequestResponse<User[]>> {
    const p = page && parseInt(page.toString()) || 1;
    const pp = per_page && parseInt(per_page.toString()) || 10;
    
    const { response, total_count } = await this.users.findAll(p, pp);
    return {
      success: true,
      result: response,
      result_info: {
        page: p,
        per_page: pp,
        total_pages: Math.ceil(total_count / pp),
        total_count,
        count: response.length
      }
    };
  }

  @Get(':id')
  async findOne(@Param('id') id: string): Promise<RequestResponse<User>> {
    const result = await this.users.findOne(id);
    return { success: true, result: result };
  }

  @Post()
  async create(@Body() body: CreateUserData): Promise<RequestResponse<User>> {
    const result = await this.users.create(body);
    return { success: true, result: result };
  }

  @Put(':id')
  async update(@Param('id') id: string, @Body() body: UpdateUserData): Promise<RequestResponse<User>> {
    const result = await this.users.update(id, body);
    return { success: true, result: result };
  }

  @Get(':id/deletion-preview')
  async deletionPreview(@Param('id') id: string): Promise<RequestResponse<UserDeletionPreview>> {
    return { success: true, result: await this.deletion.preview(id) };
  }

  @Delete(':id')
  async delete(@Param('id') id: string, @Body() body?: ConfirmUserDeletion): Promise<RequestResponse<void>> {
    await this.deletion.delete(id, body?.confirmation, body?.mode);
    return { success: true, result: undefined };
  }
}
