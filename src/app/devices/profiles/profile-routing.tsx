'use client';

import { useState, type FormEvent } from 'react';
import { Globe, Network, Plus, Trash2, type LucideIcon } from 'lucide-react';
import type { DeviceProfileFallbackDomain, DeviceProfileRoute, DeviceProfileRouting } from '@shared/types';
import { getProfileRouting, updateProfileFallback, updateProfileSplitTunnels } from '@/lib/api';
import { toast } from '@/lib/toast';
import { DetailPanel, SectionEmpty, SectionError, SectionLoading, useDeviceData } from '../[id]/device-detail-ui';
import { ProfileDialog, ProfilePick, profileError, requireProfileData } from './profile-ui';

const modes = [{ value: 'unknown', label: 'Select a mode' }, { value: 'exclude', label: 'Exclude routes from WARP' }, { value: 'include', label: 'Include only these routes in WARP' }] as const;
const routeKinds = [{ value: 'address', label: 'CIDR range' }, { value: 'host', label: 'Hostname' }] as const;
type Entry = { id: number; value: string; description: string; kind: 'address' | 'host'; resolvers: string };

export function ProfileRouting({ id }: { id: string }) {
  const { result, reload } = useDeviceData(id, getProfileRouting, 'CloudGate could not load profile routing.');
  const [editor, setEditor] = useState<'split' | 'fallback'>();
  const routing = result && 'value' in result ? result.value : null;
  return <div id="profile-routing" className="scroll-mt-5">
    {!result ? <SectionLoading label="Loading profile routing" /> : 'error' in result ? <SectionError message={result.error} retry={reload} /> : routing && (
      <div className="grid gap-5 lg:grid-cols-2">
        <RoutingPanel title="Split Tunnels" icon={Network} subtitle={routing.mode === 'unknown' ? 'Mode unreported' : modes.find(mode => mode.value === routing.mode)?.label} onEdit={() => setEditor('split')}>
          <NetworkEntries entries={routing.routes.map(route => ({ value: route.address ?? route.host, note: route.description }))} empty="No explicit routes returned." />
        </RoutingPanel>
        <RoutingPanel title="Local Domain Fallback" icon={Globe} subtitle={`${routing.fallbackDomains.length} ${routing.fallbackDomains.length === 1 ? 'domain' : 'domains'}`} onEdit={() => setEditor('fallback')}>
          <NetworkEntries entries={routing.fallbackDomains.map(domain => ({ value: domain.suffix, note: [domain.dns_server?.join(', '), domain.description].filter(Boolean).join(' · ') }))} empty="No fallback domains configured." />
        </RoutingPanel>
        {editor && <RoutingEditor id={id} kind={editor} routing={routing} onClose={() => setEditor(undefined)} onSave={() => { setEditor(undefined); reload(); }} />}
      </div>
    )}
  </div>;
}

function RoutingPanel({ title, subtitle, icon, onEdit, children }: { title: string; subtitle?: string; icon: LucideIcon; onEdit: () => void; children: React.ReactNode }) {
  return <DetailPanel title={title} subtitle={subtitle} icon={icon} className="flex flex-col hover:translate-y-0" contentClassName="flex grow flex-col">
    {children}
    <div className="mt-auto pt-4"><button type="button" className="btn-ghost text-sm" onClick={onEdit}>Edit {title}</button></div>
  </DetailPanel>;
}

function NetworkEntries({ entries, empty }: { entries: { value: string; note?: string }[]; empty: string }) {
  if (!entries.length) return <SectionEmpty>{empty}</SectionEmpty>;
  return <ul className="max-h-72 divide-y divide-white/8 overflow-y-auto rounded-xl border border-white/8">
    {entries.map(({ value, note }, index) => <li key={`${value}-${index}`} className="px-3 py-2.5">
      <span className="wrap-break-word font-mono text-xs text-slate-100">{value}</span>
      {note && <p className="mt-1 wrap-break-word text-xs text-slate-400">{note}</p>}
    </li>)}
  </ul>;
}

function RoutingEditor({ id, kind, routing, onClose, onSave }: { id: string; kind: 'split' | 'fallback'; routing: DeviceProfileRouting; onClose: () => void; onSave: () => void }) {
  const split = kind === 'split';
  const title = split ? 'Split Tunnels' : 'Local Domain Fallback';
  const [mode, setMode] = useState(routing.mode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [entries, setEntries] = useState<Entry[]>(() => split ? routing.routes.map((route, index) => ({
    id: index, value: route.address ?? route.host, description: route.description ?? '', kind: route.address ? 'address' : 'host', resolvers: '',
  })) : routing.fallbackDomains.map((domain, index) => ({ id: index, value: domain.suffix, description: domain.description ?? '', kind: 'host', resolvers: domain.dns_server?.join(', ') ?? '' })));

  const changeEntry = (entryId: number, values: Partial<Entry>) => setEntries(current => current.map(entry => entry.id === entryId ? { ...entry, ...values } : entry));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || (split && mode === 'unknown')) return;
    setSaving(true);
    setError('');
    try {
      if (split && mode !== 'unknown') {
        const routes: DeviceProfileRoute[] = entries.map(entry => ({ ...(entry.kind === 'host' ? { host: entry.value } : { address: entry.value }), description: entry.description }));
        const { data } = await updateProfileSplitTunnels(id, { revision: routing.revision, mode, routes });
        requireProfileData(data, 'CloudGate could not save Split Tunnels.');
      } else {
        const domains: DeviceProfileFallbackDomain[] = entries.map(entry => ({ suffix: entry.value, description: entry.description,
          dns_server: entry.resolvers.split(',').map(ip => ip.trim()).filter(Boolean) }));
        const { data } = await updateProfileFallback(id, { revision: routing.revision, domains });
        requireProfileData(data, 'CloudGate could not save Local Domain Fallback.');
      }
      toast.success(`${title} saved.`);
      onSave();
    } catch (failure) {
      setError(profileError(failure).message);
      toast.failure(failure, `Could not save ${title}.`);
    } finally { setSaving(false); }
  }

  return <ProfileDialog onClose={onClose} title={`Edit ${title}`} busy={saving} footer={
    <><button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>Cancel</button>
      <button type="submit" form="device-profile-routing-form" className="btn-orange disabled:opacity-50" disabled={saving || (split && mode === 'unknown')}>{saving ? 'Saving…' : `Save ${title}`}</button></>
  }>
    <form id="device-profile-routing-form" onSubmit={save} className="space-y-4">
      {split && <div>
        <label htmlFor="split-tunnel-mode" className="mb-2 block text-sm text-slate-300">Mode</label>
        <ProfilePick id="split-tunnel-mode" value={mode} items={modes} onChange={setMode} />
        {mode !== routing.mode && <p className="mt-2 text-sm text-amber-300">Changing modes changes which traffic travels through WARP. Review every route before saving.</p>}
      </div>}
      {entries.map((entry, index) => <fieldset key={entry.id} className="space-y-3 rounded-xl border border-white/10 p-3" disabled={saving}>
        <legend className="px-1 text-sm text-slate-300">{split ? 'Route' : 'Domain'} {index + 1}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {split ? <div><label htmlFor={`route-kind-${entry.id}`} className="mb-1 block text-xs text-slate-400">Route type</label>
            <ProfilePick id={`route-kind-${entry.id}`} value={entry.kind} items={routeKinds} onChange={kind => changeEntry(entry.id, { kind })} /></div> : null}
          <label className="block text-xs text-slate-400">{split ? (entry.kind === 'host' ? 'Hostname' : 'CIDR range') : 'Domain suffix'}
            <input className="input-glass mt-1" required value={entry.value} onChange={event => changeEntry(entry.id, { value: event.target.value })} /></label>
          {!split && <label className="block text-xs text-slate-400">DNS resolver IPs, comma-separated
            <input className="input-glass mt-1" value={entry.resolvers} onChange={event => changeEntry(entry.id, { resolvers: event.target.value })} /></label>}
        </div>
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-xs text-slate-400">Description
            <input className="input-glass mt-1" maxLength={100} value={entry.description} onChange={event => changeEntry(entry.id, { description: event.target.value })} /></label>
          <button type="button" className="btn-ghost px-3" aria-label={`Remove ${split ? 'route' : 'domain'} ${index + 1}`} onClick={() => setEntries(current => current.filter(item => item.id !== entry.id))}>
            <Trash2 aria-hidden className="h-4 w-4 text-red-300" />
          </button>
        </div>
      </fieldset>)}
      <button type="button" className="btn-ghost inline-flex items-center gap-2 text-sm" disabled={saving} onClick={() => setEntries(current => [...current,
        { id: (current.at(-1)?.id ?? -1) + 1, value: '', description: '', kind: 'address', resolvers: '' }])}>
        <Plus aria-hidden className="h-4 w-4" /> Add {split ? 'route' : 'domain'}
      </button>
      {error && <SectionError message={error} />}
    </form>
  </ProfileDialog>;
}
