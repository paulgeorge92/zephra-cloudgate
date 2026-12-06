import Link from 'next/link';
import type { GatewayLogAction } from '@shared/types';

export const logLabels = { dns: 'DNS', network: 'Network', http: 'HTTP' } as const;
export const logCounts = new Intl.NumberFormat('en-IN');
const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });

export interface LogNames {
  devices: ReadonlyMap<string, string>;
  policies: ReadonlyMap<string, string>;
}

export function countryName(value: string) {
  return /^[A-Z]{2}$/i.test(value) ? countryNames.of(value.toUpperCase()) ?? value : value;
}

export const actionColors: Record<GatewayLogAction, string> = {
  Allow: '#38bdf8',
  Block: '#fb7185',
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

export function LogPolicy({ id, names }: { id: string | null; names: LogNames }) {
  if (!id) return '—';
  const name = names.policies.get(id.toLowerCase());
  return name ? <Link className="text-orange-300 underline-offset-4 hover:underline" href={`/firewall/${encodeURIComponent(id)}`}
    onClick={event => event.stopPropagation()}>{name}</Link> : id;
}

export function LogError({ message, retry }: { message: string; retry: () => void }) {
  return <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 text-sm text-amber-200" role="alert">
    <p>{message}</p>
    <button type="button" onClick={retry} className="mt-2 font-semibold underline underline-offset-4">Try again</button>
  </div>;
}
