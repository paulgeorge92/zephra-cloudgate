'use client';

import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { getDomains } from '@/lib/api';
import { Select, SelectContent, SelectItem, SelectPortal, SelectTrigger } from '@/components/ui/select';

type Zone = { id: string; name: string };
export type PublicHostnameRow = { id: string; subdomain: string; zone: string; original?: string };

let nextRowId = 0;

export function createPublicHostnameRow(original?: string): PublicHostnameRow {
  return { id: String(++nextRowId), subdomain: '', zone: '', original };
}

export function getPublicHostnameValue(row: PublicHostnameRow) {
  if (row.original) return row.original;
  const subdomain = row.subdomain.trim().toLowerCase();
  return subdomain && row.zone ? `${subdomain}.${row.zone.toLowerCase()}` : '';
}

function splitHostname(value: string, zones: Zone[]) {
  const hostname = value.trim().replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0].replace(/\.$/, '').toLowerCase();
  const zone = zones.reduce((match, candidate) => {
    const name = candidate.name.toLowerCase();
    return name.length > match.length && (hostname === name || hostname.endsWith('.' + name)) ? name : match;
  }, '');
  return { subdomain: zone ? hostname.slice(0, -(zone.length + 1)) : '', zone };
}

export function usePublicHostnameZones(active: boolean) {
  const [state, setState] = useState<{ zones: Zone[]; loaded: boolean; error?: boolean }>({ zones: [], loaded: false });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active) return;
    let current = true;
    getDomains().then(({ data }) => {
      if (!data.success || !Array.isArray(data.result)) throw new Error('Domains unavailable');
      if (current) setState({ zones: data.result, loaded: true });
    }).catch(() => {
      if (current) setState({ zones: [], loaded: true, error: true });
    });
    return () => { current = false; };
  }, [active, attempt]);
  return { ...state, retry: () => { setState({ zones: [], loaded: false }); setAttempt(value => value + 1); } };
}

export default function ApplicationPublicHostnames({ rows, onChange, zoneOptions, disabled, popupClassName }: {
  rows: PublicHostnameRow[];
  onChange: (rows: PublicHostnameRow[]) => void;
  zoneOptions: ReturnType<typeof usePublicHostnameZones>;
  disabled?: boolean;
  popupClassName?: string;
}) {
  const { zones, loaded, error, retry } = zoneOptions;
  const domains = zones.map(zone => ({ label: zone.name, value: zone.name.toLowerCase() }));
  return (
    <div className="border-t border-white/10 pt-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-medium text-white">Public URL Configuration</h3>
        <button type="button" disabled={disabled} onClick={() => onChange([...rows, createPublicHostnameRow()])}
          className="btn-ghost flex h-9 items-center gap-2 px-3 text-xs">
          <Plus className="w-4 h-4" /> Add URL
        </button>
      </div>
      <p className="mb-3 text-xs text-slate-400">Each public hostname can be assigned to one application.</p>
      {!loaded && <p role="status" className="mb-2 text-xs text-slate-400">Loading domains…</p>}
      {error && <p className="mb-2 text-xs text-amber-300">Could not load Cloudflare domains. <button type="button" onClick={retry} disabled={disabled} className="underline">Retry</button></p>}
      {loaded && !error && !zones.length && <p className="mb-2 text-xs text-slate-400">No Cloudflare zones are available.</p>}
      <div className="custom-scrollbar max-h-56 space-y-3 overflow-y-auto pr-2">
        {rows.map((row, index) => {
          const value = row.original ? splitHostname(row.original, zones) : row;
          const update = (patch: Partial<Pick<PublicHostnameRow, 'subdomain' | 'zone'>>) =>
            onChange(rows.map(item => item.id === row.id ? { id: row.id, subdomain: value.subdomain, zone: value.zone, ...patch } : item));
          return (
            <div key={row.id} className="space-y-1">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto]">
                <input type="text" aria-label={`Subdomain ${index + 1}`} placeholder="subdomain" value={value.subdomain}
                  disabled={disabled} onChange={event => update({ subdomain: event.target.value })} className="input-glass col-span-full min-w-0 sm:col-span-1 sm:text-right" />
                <span aria-hidden="true" className="hidden text-lg font-bold text-slate-400 sm:block">.</span>
                <Select items={domains} value={value.zone || null} disabled={disabled || !zones.length}
                  onValueChange={zone => { if (zone) update({ zone }); }}>
                  <SelectTrigger aria-label={`Zone ${index + 1}`} className="min-w-0" placeholder="Select domain..." />
                  <SelectPortal>
                    <SelectContent className={popupClassName}>
                      {domains.map(domain => <SelectItem key={domain.value} value={domain.value}>{domain.label}</SelectItem>)}
                    </SelectContent>
                  </SelectPortal>
                </Select>
                <button type="button" aria-label={`Remove URL ${index + 1}`} disabled={disabled || rows.length === 1}
                  onClick={() => onChange(rows.filter(item => item.id !== row.id))}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.02] text-slate-400 transition-all hover:border-red-400/30 hover:bg-red-500/10 hover:text-red-300 disabled:opacity-40">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              {row.original && !value.zone && <p className="break-all text-xs text-slate-400">Saved hostname {row.original}</p>}
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-slate-500">A CNAME record is created for a new hostname.</p>
    </div>
  );
}
