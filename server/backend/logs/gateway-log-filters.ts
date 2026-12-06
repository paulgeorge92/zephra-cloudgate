import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { gatewayLogActions, type GatewayLogAction, type GatewayLogCategory, type GatewayLogFilters } from '../shared/types';
import { requireEmail } from '../users/identity.util';
import { gatewayActionSql } from './gateway-log-actions';

export function gatewayLogFilters(actions?: string, email?: string): GatewayLogFilters {
  if (actions !== undefined && (typeof actions !== 'string' || actions.length > 128)) {
    throw new BadRequestException('Choose valid Gateway actions.');
  }
  const selected = (actions ? actions.split(',') : []) as GatewayLogAction[];
  if (selected.some(action => !gatewayLogActions.includes(action))) {
    throw new BadRequestException('Choose valid Gateway actions.');
  }
  return { actions: Array.from(new Set(selected)), email: email === undefined || email === '' ? '' : requireEmail(email) };
}

export function gatewayLogFilterSql(category: GatewayLogCategory, filters?: GatewayLogFilters) {
  const actions = filters?.actions.length
    ? Prisma.sql`AND ${gatewayActionSql(category)} IN (${Prisma.join(filters.actions)})`
    : Prisma.empty;
  const email = filters?.email ? Prisma.sql`AND lower(trim("email")) = ${filters.email}` : Prisma.empty;
  return Prisma.sql`${actions} ${email}`;
}
