'use client';

import { ChevronDown, FlaskConical, History, IdCard } from 'lucide-react';
import { useState } from 'react';
import type { DeviceHistory, DeviceRegistration } from '@shared/types';
import { getDeviceHistory, getDeviceRegistrations, getDeviceSyntheticTests } from '@/lib/api';
import { formatDeviceDate, profileName, warpMode, warpStatus } from '../device-display';
import { DetailFields, DetailPanel, measure, SectionEmpty, SectionError, SectionLoading, useDeviceData } from './device-detail-ui';
import { RegistrationRevocationDialog } from './device-control';

const registrationLabels: Record<string, string> = { warp: 'WARP client', browser_extension: 'Browser extension' };
const registrationStyles = {
  active: 'border-emerald-400/20 bg-emerald-400/10 text-emerald-300',
  revoked: 'border-amber-400/20 bg-amber-400/10 text-amber-300',
  deleted: 'border-rose-400/20 bg-rose-400/10 text-rose-300',
};

export function DeviceRegistrations({ id, canRevoke, onRevoked }: { id: string; canRevoke: boolean; onRevoked: () => void }) {
  const [selected, setSelected] = useState<string>();
  const { result, reload } = useDeviceData(id, getDeviceRegistrations, 'CloudGate could not load device registrations.');
  return <DetailPanel title="Device registrations" icon={IdCard} subtitle="Cloudflare enrollments associated with this physical device.">
    {!result ? <SectionLoading label="Loading registrations" /> : 'error' in result ? (
      <SectionError message={result.error} retry={reload} />
    ) : result.value?.length ? (
      <div className="space-y-3">{result.value.map(registration => <RegistrationCard key={registration.id} registration={registration}
        onRevoke={canRevoke && registration.status === 'active' && registration.registration_type === 'warp' ? () => setSelected(registration.id) : undefined} />)}</div>
    ) : <SectionEmpty>No registrations were returned for this device.</SectionEmpty>}
    {selected && <RegistrationRevocationDialog key={selected} id={id} registrationId={selected} onClose={() => setSelected(undefined)}
      onSaved={() => { setSelected(undefined); onRevoked(); }} />}
  </DetailPanel>;
}

function RegistrationCard({ registration, onRevoke }: { registration: DeviceRegistration; onRevoke?: () => void }) {
  const type = registrationLabels[registration.registration_type ?? ''] || registration.registration_type || 'Unknown client';
  const email = registration.user?.email;
  const name = registration.user?.name;
  const profile = profileName(registration.profile);
  return (
    <details className="group overflow-hidden rounded-xl border border-white/10 bg-black/15 open:border-white/16">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3.5 hover:bg-white/4 [&::-webkit-details-marker]:hidden">
        <IdCard aria-hidden className="hidden h-5 w-5 shrink-0 text-slate-400 sm:block" />
        <div className="min-w-0 flex-1">
          <p className="wrap-break-word text-sm font-semibold text-white">{name || email || type}</p>
          <p className="mt-0.5 wrap-break-word text-xs text-slate-400">{[name ? email : undefined, type, profile].filter(Boolean).join(' · ')}</p>
        </div>
        <span className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold capitalize ${registrationStyles[registration.status]}`}>{registration.status}</span>
        <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" />
      </summary>
      <div className="px-4 pt-1 pb-4">
        <DetailFields fields={[
          ['Registration ID', registration.id], ['Registration client', type], ['User ID', registration.user?.id], ['Email', email],
          ['Device profile', profile], ['Profile ID', registration.profile?.id], ['Profile status', registration.profile?.deleted ? 'Deleted' : undefined],
          ['Client version', registration.client_version], ['Tunnel protocol', registration.tunnel_type],
          ['WARP IPv4', registration.virtual_ipv4], ['WARP IPv6', registration.virtual_ipv6], ['Created', formatDeviceDate(registration.created_at)],
          ['Last seen', formatDeviceDate(registration.last_seen_at)], ['Updated', formatDeviceDate(registration.updated_at)],
          ['Revoked', formatDeviceDate(registration.revoked_at)], ['Deleted', formatDeviceDate(registration.deleted_at)],
        ]} optional />
        {onRevoke && <button type="button" className="btn-ghost mt-4 border-rose-400/25 text-rose-300" onClick={onRevoke}>Revoke registration</button>}
      </div>
    </details>
  );
}

export function DeviceDiagnostics({ id }: { id: string }) {
  const history = useDeviceData(id, getDeviceHistory, 'CloudGate could not load connection history.');
  const synthetic = useDeviceData(id, getDeviceSyntheticTests, 'CloudGate could not load synthetic test results.');
  return (
    <div className="space-y-5">
      <DetailPanel title="Connection history" icon={History} subtitle="Hourly WARP observations over the last 24 hours.">
        {!history.result ? <SectionLoading label="Loading connection history" /> : 'error' in history.result ? (
          <SectionError message={history.result.error} retry={history.reload} />
        ) : history.result.value?.points.length ? <HistoryTimeline history={history.result.value} /> : (
          <SectionEmpty>No WARP observations in this time range.</SectionEmpty>
        )}
      </DetailPanel>
      <DetailPanel title="Synthetic test results" icon={FlaskConical} subtitle="HTTP and traceroute measurements reported for this device.">
        {!synthetic.result ? <SectionLoading label="Loading synthetic tests" /> : 'error' in synthetic.result ? (
          <SectionError message={synthetic.result.error} retry={synthetic.reload} />
        ) : synthetic.result.value?.length ? (
          <div className="grid gap-3 lg:grid-cols-2">{synthetic.result.value.map(test => (
            <article key={test.id} className="min-w-0 rounded-xl border border-white/10 bg-black/15 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="wrap-break-word text-sm font-semibold text-white">{test.name || 'Unnamed test'}</h3>
                <span className="rounded-md bg-orange-400/10 px-2 py-0.5 text-[11px] font-medium text-orange-300">{test.kind === 'http' ? 'HTTP' : 'Traceroute'}</span>
                {test.enabled === false && <span className="text-xs text-slate-400">Disabled</span>}
              </div>
              {test.host && <p className="mt-1 wrap-break-word font-mono text-xs text-slate-400">{test.host}</p>}
              <div className="mt-4"><DetailFields fields={[
                [test.kind === 'http' ? 'Average fetch time' : 'Average round-trip time', measure(test.averageMs, ' ms')],
                ['Latest observation', measure(test.latestMs, ' ms')], ['Observed at', formatDeviceDate(test.observedAt)], ['Run interval', test.interval],
              ]} optional /></div>
            </article>
          ))}</div>
        ) : <SectionEmpty>No HTTP or traceroute measurements were returned for this device.</SectionEmpty>}
      </DetailPanel>
    </div>
  );
}

function HistoryTimeline({ history }: { history: DeviceHistory }) {
  const hour = 3_600_000;
  const byHour = new Map<string, string>();
  for (const point of [...history.points].reverse()) {
    if (point.status) byHour.set(new Date(Math.floor(Date.parse(point.timestamp) / hour) * hour).toISOString(), point.status);
  }
  const finalHour = Math.floor(Date.parse(history.to) / hour) * hour;
  const hours = Array.from({ length: 24 }, (_, index) => new Date(finalHour - (23 - index) * hour).toISOString());

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-white/8 bg-black/20 p-3 sm:p-4">
        <div className="mb-3 flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-slate-400">
          <span>{formatDeviceDate(history.from)}</span><span>{formatDeviceDate(history.to)}</span>
        </div>
        <div className="flex gap-0.5 sm:gap-1" aria-hidden>
          {hours.map(timestamp => {
            const status = byHour.get(timestamp);
            const state = warpStatus(status);
            return <div key={timestamp} className={`h-6 min-w-0 flex-1 rounded-sm ${status ? `${state.dot} opacity-80` : 'bg-white/8'}`}
              title={`${formatDeviceDate(timestamp)} · ${status ? state.label : 'No status reported'}`} />;
          })}
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-[11px] text-slate-400">
          {[warpStatus('connected'), warpStatus('disconnected'), warpStatus('connecting'), { label: 'Other', dot: 'bg-slate-500' }, { label: 'No status reported', dot: 'bg-white/12' }].map(state => (
            <span key={state.label} className="inline-flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${state.dot}`} />{state.label}</span>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto rounded-xl border border-white/8">
        <table className="w-full whitespace-nowrap text-left text-xs">
          <thead className="bg-white/4 text-slate-400"><tr>
            {['Observed at', 'Status', 'Mode', 'Connection', 'Tunnel', 'Wi-Fi signal', 'RTT ↑ / ↓'].map(title => <th key={title} scope="col" className="px-3 py-3 font-medium">{title}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-white/8 text-slate-200">
            {history.points.map(point => {
              const state = warpStatus(point.status);
              const rtt = [measure(point.upstreamRttMs, ' ms'), measure(point.downstreamRttMs, ' ms')];
              return <tr key={point.timestamp}>
                <td className="px-3 py-2.5">{formatDeviceDate(point.timestamp)}</td>
                <td className={`px-3 py-2.5 capitalize ${state.color}`}>{point.status ? state.label : '—'}</td>
                <td className="px-3 py-2.5">{warpMode(point.mode) || '—'}</td>
                <td className="px-3 py-2.5">{point.connectionType || '—'}</td>
                <td className="px-3 py-2.5">{point.tunnelType || '—'}</td>
                <td className="px-3 py-2.5">{measure(point.wifiStrengthDbm, ' dBm') ?? '—'}</td>
                <td className="px-3 py-2.5">{rtt.some(Boolean) ? rtt.map(value => value || '—').join(' / ') : '—'}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
