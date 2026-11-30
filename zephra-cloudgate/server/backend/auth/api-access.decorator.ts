import { Reflector } from '@nestjs/core';

export const ApiAccess = Reflector.createDecorator<'public' | 'setup'>();
