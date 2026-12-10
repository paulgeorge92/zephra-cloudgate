import Link from 'next/link';
import type { LogNames } from '@shared/gateway-log-columns';
import { gatewayLogPolicyId } from '@shared/gateway-log-policy-id';
import type { GatewayLogAction, GatewayLogCategory, GatewayLogFilters, GatewayLogRanking } from '@shared/types';

export const logLabels = { dns: 'DNS', network: 'Network', http: 'HTTP' } as const;
export const logCounts = new Intl.NumberFormat('en-IN');
export { countryName, type LogNames } from '@shared/gateway-log-columns';

export const actionColors: Record<GatewayLogAction, string> = {
  Allow: '#38bdf8',
  Block: '#fb7185',
  Bypass: '#f59e0b',
  Override: '#a78bfa',
  'Safe Search': '#c084fc',
  Authenticate: '#2dd4bf',
  'Audit SSH': '#818cf8',
  'Do not inspect': '#fbbf24',
  Isolate: '#a3e635',
  Other: '#94a3b8',
};

export function LogAction({ action }: { action: GatewayLogAction }) {
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-slate-200">
    <span aria-hidden className="size-1.5 rounded-full" style={{ backgroundColor: actionColors[action] }} />{action}
  </span>;
}

export function LogPolicy({ id, names, recordedName }: { id: string | null; names: LogNames; recordedName?: string | null }) {
  if (!id) return recordedName || '—';
  const key = gatewayLogPolicyId(id);
  const name = names.policies.get(key);
  if (!name) return recordedName || 'Unknown policy';
  if (names.globalPolicies?.has(key)) return recordedName || name;
  return <Link className="text-orange-300 underline-offset-4 hover:underline" href={`/firewall/${encodeURIComponent(key)}`}
    onClick={event => event.stopPropagation()}>{recordedName || name}</Link>;
}

type DrilldownKind = 'target' | 'blockedTarget' | 'device' | 'blockedUser' | 'policy';
export type LogDrilldown = { category: GatewayLogCategory; kind: DrilldownKind; value: string };

export function drilldownKind(kind: GatewayLogRanking['kind']): kind is DrilldownKind {
  return kind !== 'country' && kind !== 'uniqueHttpHosts';
}

export function drilldownName(kind: GatewayLogRanking['kind'], value: string, names: LogNames) {
  if (kind === 'policy') return names.policies.get(gatewayLogPolicyId(value)) ?? 'Unknown policy';
  if (kind === 'device') return names.devices.get(value.toLowerCase()) ?? value;
  return value;
}

export function withDrilldown(filters: GatewayLogFilters, drilldown?: LogDrilldown): GatewayLogFilters {
  if (!drilldown) return filters;
  switch (drilldown.kind) {
    case 'target': return { ...filters, target: drilldown.value };
    case 'blockedTarget': return { ...filters, target: drilldown.value, actions: ['Block'] };
    case 'device': return { ...filters, deviceId: drilldown.value };
    case 'blockedUser': return { ...filters, email: drilldown.value, actions: ['Block'] };
    case 'policy': return { ...filters, policyId: drilldown.value, actions: ['Block'] };
  }
}

export function LogError({ message, retry }: { message: string; retry: () => void }) {
  return <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 text-sm text-amber-200" role="alert">
    <p>{message}</p>
    <button type="button" onClick={retry} className="mt-2 font-semibold underline underline-offset-4">Try again</button>
  </div>;
}
