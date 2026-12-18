import { Prisma } from '@prisma/client';
import type { GatewayLogCategory } from '../shared/types';

export function normalizeGatewayAction(category: GatewayLogCategory, raw: string | null | undefined,
  blocked = false, overridden = false) {
  const action = (raw ?? '').trim().toLowerCase().replace(/[_\s-]/g, '');
  if (category === 'dns' && blocked) return 'Block';
  if (category === 'dns' && action === 'overrideforsafesearch') return 'Safe Search';
  if (category === 'dns' && overridden) return 'Override';
  if (['block', 'blocked', 'deny', 'denied', 'blockedrule', 'blockedbyrule', 'blockedbycategory', 'blockedalwayscategory'].includes(action)) return 'Block';
  if (['allow', 'allowed', 'allowedrule', 'allowedbyrule', 'allowedonnopolicymatch', 'allowedonnolocation', 'allowedonnorulematch'].includes(action)) return 'Allow';
  if (['bypass', 'bypassed'].includes(action)) return 'Bypass';
  if (['overrideforsafesearch', 'safesearch'].includes(action)) return 'Safe Search';
  if (['override', 'overridden', 'overrideapplied'].includes(action)) return 'Override';
  if (['authenticate', 'authentication'].includes(action)) return 'Authenticate';
  if (['auditssh', 'ssh'].includes(action)) return 'Audit SSH';
  if (['donotinspect', 'noinspect'].includes(action)) return 'Do not inspect';
  if (['isolate', 'isolated', 'isolation'].includes(action)) return 'Isolate';
  return 'Other';
}

export function gatewayActionSql(category: GatewayLogCategory) {
  const rawAction = category === 'dns' ? Prisma.sql`"decision"` : Prisma.sql`"action_name"`;
  const action = Prisma.sql`replace(replace(replace(lower(trim(${rawAction})), '_', ''), '-', ''), ' ', '')`;
  const dnsFlags = category === 'dns'
    ? Prisma.sql`WHEN "blocked" = 1 THEN 'Block'
                 WHEN ${action} = 'overrideforsafesearch' THEN 'Safe Search'
                 WHEN "overridden" = 1 THEN 'Override'`
    : Prisma.empty;
  return Prisma.sql`CASE ${dnsFlags}
    WHEN ${action} IN ('block', 'blocked', 'deny', 'denied', 'blockedrule', 'blockedbyrule', 'blockedbycategory', 'blockedalwayscategory') THEN 'Block'
    WHEN ${action} IN ('allow', 'allowed', 'allowedrule', 'allowedbyrule', 'allowedonnopolicymatch', 'allowedonnolocation', 'allowedonnorulematch') THEN 'Allow'
    WHEN ${action} IN ('bypass', 'bypassed') THEN 'Bypass'
    WHEN ${action} IN ('overrideforsafesearch', 'safesearch') THEN 'Safe Search'
    WHEN ${action} IN ('override', 'overridden', 'overrideapplied') THEN 'Override'
    WHEN ${action} IN ('authenticate', 'authentication') THEN 'Authenticate'
    WHEN ${action} IN ('auditssh', 'ssh') THEN 'Audit SSH'
    WHEN ${action} IN ('donotinspect', 'noinspect') THEN 'Do not inspect'
    WHEN ${action} IN ('isolate', 'isolated', 'isolation') THEN 'Isolate'
    ELSE 'Other' END`;
}
