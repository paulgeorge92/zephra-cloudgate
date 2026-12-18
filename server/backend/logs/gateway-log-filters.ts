import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { gatewayLogActions, type GatewayLogAction, type GatewayLogCategory, type GatewayLogFilters } from '../shared/types';
import { gatewayLogPolicyId } from '../shared/gateway-log-policy-id';
import { requireEmail } from '../users/identity.util';
import { gatewayActionSql } from './gateway-log-actions';

export type GatewayLogFilterQuery = Partial<Record<keyof GatewayLogFilters, string>>;

function filterValue(value: string | undefined, valid: RegExp, name: string) {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !valid.test(value.trim())) throw new BadRequestException(`Choose a valid Gateway ${name}.`);
  return value.trim().toLowerCase();
}

const resourceId = /^[a-z0-9_-]{1,255}$/i;
const trafficTarget = /^[a-z0-9._:\[\]-]{1,255}$/i;

export function gatewayLogFilters({ actions, email, deviceId, policyId, target, userId }: GatewayLogFilterQuery): GatewayLogFilters {
  if (actions !== undefined && (typeof actions !== 'string' || actions.length > 128)) {
    throw new BadRequestException('Choose valid Gateway actions.');
  }
  const selected = (actions ? actions.split(',') : []) as GatewayLogAction[];
  if (selected.some(action => !gatewayLogActions.includes(action))) {
    throw new BadRequestException('Choose valid Gateway actions.');
  }
  const policy = filterValue(policyId, resourceId, 'policy');
  return {
    actions: Array.from(new Set(selected)),
    email: email === undefined || email === '' ? '' : requireEmail(email),
    deviceId: filterValue(deviceId, resourceId, 'device'),
    policyId: policy && gatewayLogPolicyId(policy),
    target: filterValue(target, trafficTarget, 'traffic target'),
    ...(userId ? { userId: filterValue(userId, resourceId, 'user') } : {}),
  };
}

export function gatewayLogPolicySql(category: GatewayLogCategory) {
  const column = category === 'dns' ? Prisma.sql`"policy_uuid"` : Prisma.sql`"rule_id"`;
  const id = Prisma.sql`lower(trim(${column}))`;
  return Prisma.sql`CASE WHEN length(${id}) = 32 AND ${id} NOT GLOB '*[^0-9a-f]*' THEN
    substr(${id}, 1, 8) || '-' || substr(${id}, 9, 4) || '-' || substr(${id}, 13, 4) || '-' ||
    substr(${id}, 17, 4) || '-' || substr(${id}, 21, 12) ELSE ${id} END`;
}

const targetColumns = {
  dns: Prisma.sql`CASE WHEN trim("query") = '.' THEN '.' ELSE lower(rtrim(trim("query"), '.')) END`,
  network: Prisma.sql`lower(coalesce(nullif(trim("sni"), ''), trim("destination_ip")))`,
  http: Prisma.sql`lower(rtrim(trim("http_host"), '.'))`,
};

export function gatewayLogTargetSql(category: GatewayLogCategory) {
  return targetColumns[category];
}

export function gatewayLogFilterSql(category: GatewayLogCategory, filters?: GatewayLogFilters) {
  const actions = filters?.actions.length
    ? Prisma.sql`AND ${gatewayActionSql(category)} IN (${Prisma.join(filters.actions)})`
    : Prisma.empty;
  const email = filters?.email ? Prisma.sql`AND lower(trim("email")) = ${filters.email}` : Prisma.empty;
  const device = filters?.deviceId ? Prisma.sql`AND lower(trim("device_id")) = ${filters.deviceId}` : Prisma.empty;
  const policy = filters?.policyId ? Prisma.sql`AND ${gatewayLogPolicySql(category)} = ${filters.policyId}` : Prisma.empty;
  const target = filters?.target ? Prisma.sql`AND ${gatewayLogTargetSql(category)} = ${filters.target}` : Prisma.empty;
  const user = filters?.userId ? Prisma.sql`AND lower(trim("user_id")) = ${filters.userId}` : Prisma.empty;
  return Prisma.sql`${actions} ${email} ${device} ${policy} ${target} ${user}`;
}
