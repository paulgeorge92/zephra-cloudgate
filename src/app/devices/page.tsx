'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, HardDrive, Search } from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import ManageInCloudflare, { useCloudflareAccountId } from '@/components/cloudflare/ManageInCloudflare';
import { getDevices } from '@/lib/api';
import type { Device } from '@shared/types';
import { DeviceTypeIcon, deviceModel, deviceName, deviceOs, deviceRecency, deviceRequestError, formatDeviceDate, profileName } from './device-display';

type InventoryResult = { key: string } & (
  { devices: Device[]; loadedAt: number; nextCursor?: string } | { error: string }
);

export default function DevicesPage() {
  const accountId = useCloudflareAccountId();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState<{ search: string; cursors: string[] }>({ search: '', cursors: [] });
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState<InventoryResult>();
  const cursor = query.cursors.at(-1);
  const requestKey = JSON.stringify([query.search, cursor, revision]);
  const result = response?.key === requestKey ? response : undefined;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const term = search.trim();
      setQuery(current => current.search === term ? current : { search: term, cursors: [] });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const controller = new AbortController();
    getDevices({ search: query.search || undefined, cursor }, controller.signal).then(({ data }) => {
      if (!data.success || !Array.isArray(data.result)) throw new Error(data.message || 'CloudGate could not load devices.');
      if (!controller.signal.aborted) {
        setResponse({ key: requestKey, devices: data.result, loadedAt: Date.now(), nextCursor: data.nextCursor });
      }
    }).catch(error => {
      if (!controller.signal.aborted) setResponse({ key: requestKey, error: deviceRequestError(error, 'CloudGate could not load devices.').message });
    });
    return () => controller.abort();
  }, [query.search, cursor, requestKey]);

  return (
    <AppLayout compactNavigation>
      <header className="mb-8 flex flex-wrap items-end justify-between gap-5">
        <div>
          <h1 className="mb-2 text-3xl font-bold text-white">Devices</h1>
          <p className="text-sm text-slate-400">Cloudflare Zero Trust devices with active registrations.</p>
        </div>
        <div className="relative w-full sm:w-64">
          <label htmlFor="search-devices" className="sr-only">Search devices</label>
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input id="search-devices" type="search" value={search} onChange={event => setSearch(event.target.value)}
            maxLength={200} placeholder="Search devices..." className="input-glass w-full pl-10" />
        </div>
      </header>

      {!result ? (
        <div role="status" className="flex h-64 items-center justify-center">
          <span className="sr-only">Loading devices</span>
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-orange-500 border-t-transparent" />
        </div>
      ) : 'error' in result ? (
        <div className="glass-panel p-8 text-center">
          <p role="alert" className="text-sm text-amber-200">{result.error}</p>
          <button className="btn-ghost mt-4" onClick={() => setRevision(value => value + 1)}>Try again</button>
        </div>
      ) : (
        <>
          {result.devices.length ? (
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
              {result.devices.map(device => <DeviceCard key={device.id} device={device} accountId={accountId} loadedAt={result.loadedAt} />)}
            </div>
          ) : (
            <div className="glass-panel p-10 text-center sm:p-16">
              <HardDrive aria-hidden className="mx-auto mb-4 h-12 w-12 text-slate-500" />
              <h2 className="mb-2 text-lg font-semibold text-white">{query.search ? 'No matching devices' : 'No devices found'}</h2>
              {query.search ? <button onClick={() => setSearch('')} className="btn-ghost mt-2">Clear search</button> : (
                <p className="text-sm text-slate-400">Enroll a device using the <a href="https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/download/"
                  target="_blank" rel="noopener noreferrer" className="text-orange-400 hover:underline">Cloudflare One Client</a> to see it here.</p>
              )}
            </div>
          )}
          {(query.cursors.length > 0 || result.nextCursor) && (
            <nav aria-label="Device inventory pages" className="mt-6 flex flex-wrap items-center justify-end gap-3">
              <button type="button" className="btn-ghost gap-1" disabled={!query.cursors.length}
                onClick={() => setQuery(current => ({ ...current, cursors: current.cursors.slice(0, -1) }))}>
                <ChevronLeft aria-hidden className="h-4 w-4" /> Previous
              </button>
              <span className="text-xs text-slate-400">Page {query.cursors.length + 1}</span>
              <button type="button" className="btn-ghost gap-1" disabled={!result.nextCursor || query.cursors.includes(result.nextCursor)}
                onClick={() => { if (result.nextCursor) setQuery({ ...query, cursors: [...query.cursors, result.nextCursor] }); }}>
                Next <ChevronRight aria-hidden className="h-4 w-4" />
              </button>
            </nav>
          )}
        </>
      )}
    </AppLayout>
  );
}

function DeviceCard({ device, accountId, loadedAt }: { device: Device; accountId?: string; loadedAt: number }) {
  const recency = deviceRecency(device.last_seen_at, loadedAt);
  const fields = [
    ['Last seen user', device.user?.email || device.user?.name],
    ['Last seen', formatDeviceDate(device.last_seen_at)],
    ['Operating system', deviceOs(device)],
    ['Device profile', profileName(device.profile)],
  ];

  return (
    <article className="glass-panel group min-w-0 overflow-hidden transition-colors hover:border-orange-500/35">
      <Link href={`/devices/${encodeURIComponent(device.id)}`} className="block p-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-orange-400 sm:p-6">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-orange-400/20 bg-orange-400/10 text-orange-400">
            <DeviceTypeIcon type={device.device_type} className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="wrap-break-word text-lg leading-tight font-semibold text-white">{deviceName(device)}</h2>
            <p className="mt-1 truncate text-sm text-slate-400">{deviceModel(device) || deviceOs(device) || 'Model unreported'}</p>
            <p title={device.id} className="mt-1 truncate font-mono text-xs text-slate-500">{device.id}</p>
          </div>
          <ArrowRight aria-hidden className="mt-1 h-4 w-4 shrink-0 text-slate-500 transition-colors group-hover:text-orange-400" />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${recency.style}`}>{recency.label}</span>
        </div>
        <dl className="mt-5 space-y-3 text-xs">
          {fields.map(([label, value]) => (
            <div key={label} className="grid grid-cols-[auto_minmax(0,1fr)] gap-4">
              <dt className="text-slate-400">{label}</dt>
              <dd className="wrap-break-word text-right text-slate-200">{value || '—'}</dd>
            </div>
          ))}
        </dl>
      </Link>
      {accountId && <div className="border-t border-white/8 px-5 py-3 sm:px-6">
        <ManageInCloudflare accountId={accountId} target={{ kind: 'device', id: device.id }} />
      </div>}
    </article>
  );
}
