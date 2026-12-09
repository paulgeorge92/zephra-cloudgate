import { Prisma } from '@prisma/client';
import type { GatewayLogCategory } from '../shared/types';

export function gatewayActionSql(category: GatewayLogCategory) {
  const rawAction = category === 'dns' ? Prisma.sql`"decision"` : Prisma.sql`"action_name"`;
  const action = Prisma.sql`replace(replace(replace(lower(trim(${rawAction})), '_', ''), '-', ''), ' ', '')`;
  const dnsFlags = category === 'dns'
    ? Prisma.sql`WHEN "blocked" = 1 THEN 'Block'
                 WHEN ${action} = 'overrideforsafesearch' THEN 'Safe Search'
                 WHEN "overridden" = 1 THEN 'Override'`
    : Prisma.empty;
  return Prisma.sql`CASE ${dnsFlags}
    WHEN ${action} IN ('block', 'blocked', 'deny', 'denied', 'blockedrule', 'blockedbycategory', 'blockedalwayscategory') THEN 'Block'
    WHEN ${action} IN ('allow', 'allowed', 'allowedrule', 'allowedonnopolicymatch', 'allowedonnolocation') THEN 'Allow'
    WHEN ${action} IN ('bypass', 'bypassed') THEN 'Bypass'
    WHEN ${action} IN ('overrideforsafesearch', 'safesearch') THEN 'Safe Search'
    WHEN ${action} IN ('override', 'overridden', 'overrideapplied') THEN 'Override'
    WHEN ${action} IN ('authenticate', 'authentication') THEN 'Authenticate'
    WHEN ${action} IN ('auditssh', 'ssh') THEN 'Audit SSH'
    WHEN ${action} IN ('donotinspect', 'noinspect') THEN 'Do not inspect'
    WHEN ${action} IN ('isolate', 'isolated', 'isolation') THEN 'Isolate'
    ELSE 'Other' END`;
}
