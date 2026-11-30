'use client';

import { useEffect, useState } from 'react';
import { getAccessApplicationLoginMethods, getApplicationLoginMethodOptions } from '@/lib/api';
import type { ApplicationIdentityProvider, ApplicationLoginMethods } from '@shared/types';

export default function ApplicationLoginMethodFields({ accessAppId, value, onChange }: {
  accessAppId?: string;
  value?: ApplicationLoginMethods;
  onChange: (value?: ApplicationLoginMethods) => void;
}) {
  const [state, setState] = useState<{ providers: ApplicationIdentityProvider[]; current?: ApplicationLoginMethods | null; error?: boolean }>();
  const [request, setRequest] = useState(0);
  useEffect(() => {
    let active = true;
    Promise.all([getApplicationLoginMethodOptions(), accessAppId ? getAccessApplicationLoginMethods(accessAppId) : undefined])
      .then(([options, existing]) => {
        if (!options.data.success || (existing && !existing.data.success)) throw new Error('Login methods request failed');
        if (active) setState({ providers: options.data.result ?? [], current: existing?.data.result });
      }).catch(() => { if (active) setState({ providers: [], error: true }); });
    return () => { active = false; };
  }, [accessAppId, request]);

  if (state?.current === null) return null;
  const current = state?.current;
  const settings = value ?? current ?? { mode: 'all' };
  const selected = settings.mode === 'selected' ? settings.providerIds : [];
  const providers = state?.providers ?? [];
  const editing = !accessAppId || value !== undefined;
  const selectedNames = selected.map(id => providers.find(provider => provider.id === id)?.name || 'Unavailable login method');

  function toggleProvider(id: string) {
    const providerIds = selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id];
    onChange({ mode: 'selected', providerIds, instantAuth: settings.mode === 'selected' && settings.instantAuth === true && providerIds.length === 1 });
  }

  return <fieldset className="space-y-3 rounded-lg border border-white/10 p-3 text-sm">
    <legend className="px-1 font-semibold text-white">Login methods</legend>
    {!state && <p role="status" className="text-slate-400">Loading Cloudflare login methods…</p>}
    {state?.error && <div className="flex items-center gap-2">
      <p role="alert" className="text-amber-200">Could not load login methods from Cloudflare.</p>
      <button type="button" className="btn-ghost" onClick={() => { setState(undefined); setRequest(count => count + 1); }}>Retry</button>
    </div>}
    {state && !state.error && (editing ? <>
      <label className="flex gap-2">
        <input type="checkbox" checked={settings.mode === 'all'}
          onChange={event => onChange(event.target.checked ? { mode: 'all' } : { mode: 'selected', providerIds: [] })} />
        All configured login methods
      </label>
      {settings.mode === 'selected' && <div className="space-y-2">
        {providers.map(provider => <label key={provider.id} className="flex gap-2">
          <input type="checkbox" checked={selected.includes(provider.id)} onChange={() => toggleProvider(provider.id)} />
          {provider.name} <span className="text-slate-400">({provider.type})</span>
        </label>)}
        {selected.filter(id => !providers.some(provider => provider.id === id)).map(id => <label key={id} className="flex gap-2 text-amber-200">
          <input type="checkbox" checked onChange={() => toggleProvider(id)} /> Unavailable login method
        </label>)}
        {!selected.length && <p className="text-amber-200">Select at least one login method.</p>}
        {selected.length === 1 && <label className="flex gap-2">
          <input type="checkbox" checked={!!settings.instantAuth} onChange={event => onChange({ ...settings, instantAuth: event.target.checked })} />
          Instant Auth
        </label>}
      </div>}
      {accessAppId && <>
        <p className="text-slate-400">Saving applies these settings to the existing Cloudflare Access app.</p>
        <button type="button" className="btn-ghost" onClick={() => onChange(undefined)}>Keep current login methods</button>
      </>}
    </> : <>
      <p className="text-slate-300">{settings.mode === 'all' ? 'All configured login methods' : selectedNames.join(', ')}
        {settings.mode === 'selected' && settings.instantAuth && ' · Instant Auth'}</p>
      {current && <button type="button" className="btn-ghost" onClick={() => onChange(current)}>Edit login methods</button>}
    </>)}
  </fieldset>;
}

export function loginMethodSelectionValid(value?: ApplicationLoginMethods) {
  return value?.mode !== 'selected' || value.providerIds.length > 0;
}
