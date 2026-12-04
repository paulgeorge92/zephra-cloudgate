import type { TunnelHealth } from '@shared/types';

export type TunnelHealthDisplay = TunnelHealth | 'CHECKING' | 'NOT_FOUND';

const styles: Record<TunnelHealthDisplay, { label: string; tone: string; dot: string }> = {
  HEALTHY: { label: 'Healthy', tone: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300', dot: 'bg-emerald-400' },
  DEGRADED: { label: 'Degraded', tone: 'border-amber-500/30 bg-amber-500/10 text-amber-300', dot: 'bg-amber-400' },
  DOWN: { label: 'Down', tone: 'border-red-500/30 bg-red-500/10 text-red-300', dot: 'bg-red-400' },
  INACTIVE: { label: 'Inactive', tone: 'border-slate-500/30 bg-slate-500/10 text-slate-300', dot: 'bg-slate-400' },
  UNAVAILABLE: { label: 'Status unavailable', tone: 'border-slate-500/30 bg-slate-500/10 text-slate-300', dot: 'bg-slate-400' },
  CHECKING: { label: 'Checking status', tone: 'border-slate-500/30 bg-slate-500/10 text-slate-300', dot: 'bg-slate-400 animate-pulse' },
  NOT_FOUND: { label: 'Tunnel not found', tone: 'border-slate-500/30 bg-slate-500/10 text-slate-300', dot: 'bg-slate-400' },
};

export default function TunnelHealthBadge({ health }: { health?: TunnelHealthDisplay }) {
  const { label, tone, dot } = styles[health ?? 'UNAVAILABLE'] ?? styles.UNAVAILABLE;
  return (
    <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${tone}`}>
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dot}`} />
      {label}
    </span>
  );
}
