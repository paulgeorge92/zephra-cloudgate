import { ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { SetupService } from '../setup/setup.service';
import { ApiAccess } from './api-access.decorator';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector, private readonly setup: SetupService) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const access = this.reflector.get(ApiAccess, context.getHandler());
    if (access === 'public') return true;

    if (!await super.canActivate(context)) return false;

    if (access !== 'setup' && !await this.setup.isSetupComplete()) {
      throw new ForbiddenException('Complete setup before using CloudGate management features.');
    }
    return true;
  }
}
