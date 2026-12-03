import {
  Controller,
  Post,
  Body,
  HttpCode,
  HttpStatus,
  Get,
  Request,
  Patch,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { ApiAccess } from './api-access.decorator';
import { LoginData, RequestResponse, SetupAdminData, User, AuthResponse, UpdateAdminProfileData, UpdateAdminProfileResult } from '../shared/types';

@Controller('auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  @HttpCode(HttpStatus.OK)
  @ApiAccess('public')
  @Post('login')
  async login(@Body() body: LoginData): Promise<RequestResponse<AuthResponse>> {
    const result = await this.authService.login(body?.email, body?.password);
    return { success: true, result: result };
  }

  @ApiAccess('public')
  @Post('setup')
  async setupAdmin(@Body() body: SetupAdminData): Promise<RequestResponse<AuthResponse>> {
    const result = await this.authService.createAdmin(body);
    return { success: true, result: result };
  }

  @ApiAccess('setup')
  @Get('me')
  getProfile(@Request() req: { user: User }): RequestResponse<User> {
    return { success: true, result: req.user };
  }

  @Patch('me')
  async updateProfile(
    @Request() req: { user: User },
    @Body() body: UpdateAdminProfileData,
  ): Promise<RequestResponse<UpdateAdminProfileResult>> {
    const result = await this.authService.updateAdminProfile(req.user.id, body);
    return { success: true, result };
  }
}
