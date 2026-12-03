'use client';

import { useEffect, useState } from 'react';
import AccessPolicyForm from '@/components/policies/AccessPolicyForm';
import { Select, SelectContent, SelectItem, SelectPortal, SelectTrigger } from '@/components/ui/select';
import { getApplicationPolicyOptions, getApplicationPolicySettings } from '@/lib/api';
import type { AccessPolicyDefinition, ApplicationPolicyOption, ApplicationPolicySet, ApplicationPolicySettings } from '@shared/types';

export function policyCount(value?: ApplicationPolicySet) {
  return value?.mode === 'inline' ? value.policies.length : value?.policyIds.length ?? 0;
}

export function policySummary(value: ApplicationPolicySet | undefined, options: ApplicationPolicyOption[]) {
  return (value?.mode === 'inline' ? value.policies.map(policy => policy.definition?.name || 'App-only policy')
    : value?.policyIds.map(id => options.find(option => option.id === id)?.name || id) ?? []).join(', ');
}

export default function ApplicationPolicyFields({ accessAppId, value, onChange, onEditing, onOptions }: {
  accessAppId?: string;
  value?: ApplicationPolicySet;
  onChange: (next?: ApplicationPolicySet) => void;
  onEditing?: (editing: boolean) => void;
  onOptions?: (options: ApplicationPolicyOption[]) => void;
}) {
  const [sources, setSources] = useState<{ settings?: ApplicationPolicySettings; options: ApplicationPolicyOption[] }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [confirmMode, setConfirmMode] = useState<'reusable' | 'inline'>();
  const [editing, setEditing] = useState<number>();

  useEffect(() => {
    let active = true;
    Promise.all([getApplicationPolicyOptions(), accessAppId ? getApplicationPolicySettings(accessAppId) : undefined])
      .then(([catalogue, attached]) => {
        if (!catalogue.data.success || (attached && (!attached.data.success || !attached.data.result))) throw new Error();
        if (active) {
          const options = catalogue.data.result ?? [];
          setSources({ options, settings: attached?.data.result ?? undefined });
          onOptions?.(options);
        }
      }).catch(() => { if (active) setError('Could not load Access policies from Cloudflare.'); });
    return () => { active = false; };
  }, [accessAppId, attempt, onOptions]);

  const existing = sources?.settings;
  const entries = existing?.policies ?? [];
  const settings: ApplicationPolicySet = value ?? (existing?.mode === 'inline'
    ? { mode: 'inline', policies: entries.map(policy => ({ id: policy.id })) }
    : { mode: 'reusable', policyIds: entries.map(policy => policy.id) });
  const options = sources?.options ?? [];
  const optionsById = new Map([...entries, ...options].map(option => [option.id, option]));
  const labels = settings.mode === 'reusable'
    ? settings.policyIds.map(id => optionsById.get(id)?.name ?? id)
    : settings.policies.map(policy => policy.definition?.name ?? entries.find(entry => entry.id === policy.id)?.name ?? 'App-only policy');

  function stage(next: ApplicationPolicySet) {
    onChange({ ...next, revision: existing?.revision,
      confirmModeChange: !!existing && existing.mode !== 'none' && existing.mode !== next.mode });
  }

  function changeMode(mode: 'reusable' | 'inline') {
    setConfirmMode(undefined);
    stage(mode === 'reusable' ? { mode, policyIds: [] } : { mode, policies: [] });
  }

  function chooseMode(mode: 'reusable' | 'inline') {
    if (mode === settings.mode) return;
    if (existing && existing.mode !== 'none' && existing.mode !== mode) setConfirmMode(mode);
    else changeMode(mode);
  }

  function openPolicy(index?: number) {
    setEditing(index);
    onEditing?.(index !== undefined);
  }

  function move(index: number, nextIndex: number) {
    const reorder = <T,>(items: T[]) => {
      const next = [...items];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next;
    };
    stage(settings.mode === 'reusable' ? { ...settings, policyIds: reorder(settings.policyIds) }
      : { ...settings, policies: reorder(settings.policies) });
  }

  function remove(index: number) {
    stage(settings.mode === 'reusable' ? { ...settings, policyIds: settings.policyIds.filter((_, i) => i !== index) }
      : { ...settings, policies: settings.policies.filter((_, i) => i !== index) });
  }

  const draft = settings.mode === 'inline' && editing !== undefined ? settings.policies[editing] : undefined;
  const original = draft?.id ? entries.find(entry => entry.id === draft.id) : undefined;
  const initial = draft ? { ...original, ...draft.definition } as AccessPolicyDefinition : undefined;

  return <fieldset className="space-y-3 rounded-lg border border-white/10 p-3 text-sm"
    onKeyDown={event => { if (editing !== undefined && event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault(); }}>
    <legend className="px-1 font-semibold text-white">Access policies</legend>
    {error && <div className="flex items-center gap-2">
      <p role="alert" className="text-amber-200">{error}</p>
      <button type="button" className="btn-ghost" onClick={() => { setError(''); setAttempt(count => count + 1); }}>Retry</button>
    </div>}
    {!error && !sources && <p role="status" className="text-slate-400">Loading Access policies…</p>}
    {sources && <>
      <div className="flex flex-wrap gap-3">
        <label className="flex gap-2"><input type="radio" checked={settings.mode === 'reusable'} disabled={editing !== undefined}
          onChange={() => chooseMode('reusable')} /> Reusable policies</label>
        <label className="flex gap-2"><input type="radio" checked={settings.mode === 'inline'} disabled={editing !== undefined}
          onChange={() => chooseMode('inline')} /> App-only policies</label>
      </div>
      {confirmMode && <div className="space-y-2 rounded-lg border border-amber-400/30 p-3 text-amber-200">
        <p>Switching policy type replaces the current attachments to this Access app.</p>
        <button type="button" className="btn-orange mr-2" onClick={() => changeMode(confirmMode)}>Switch policy type</button>
        <button type="button" className="btn-ghost" onClick={() => setConfirmMode(undefined)}>Cancel</button>
      </div>}
      {labels.length > 0 && <ol className="space-y-2">
        {labels.map((name, index) => <li key={settings.mode === 'reusable' ? settings.policyIds[index] : settings.policies[index].id ?? index}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 p-2">
          <span className="break-all text-slate-200">{index + 1}. {name}</span>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost" disabled={index === 0 || editing !== undefined} onClick={() => move(index, index - 1)} aria-label={`Move ${name} up`}>Up</button>
            <button type="button" className="btn-ghost" disabled={index === labels.length - 1 || editing !== undefined} onClick={() => move(index, index + 1)} aria-label={`Move ${name} down`}>Down</button>
            {settings.mode === 'inline' && <button type="button" className="btn-ghost" disabled={editing !== undefined} onClick={() => openPolicy(index)}>Edit</button>}
            <button type="button" className="btn-ghost" disabled={editing !== undefined} onClick={() => remove(index)}>Detach</button>
          </div>
        </li>)}
      </ol>}
      {labels.length > 1 && <p className="text-xs text-slate-400">Cloudflare evaluates Service Auth and Bypass first, then Allow and Block in the listed order.</p>}
      {settings.mode === 'reusable' && !options.length && <p className="text-slate-400">No reusable policies are configured on this account.</p>}
      {settings.mode === 'reusable' ? <Select value="" disabled={!options.some(option => !settings.policyIds.includes(option.id))} onValueChange={id => {
        if (id && !settings.policyIds.includes(id)) stage({ ...settings, policyIds: [...settings.policyIds, id] });
      }}>
        <SelectTrigger aria-label="Attach reusable policy" placeholder="Attach reusable policy…" className="w-full" />
        <SelectPortal><SelectContent className="z-[70]">{options.filter(option => !settings.policyIds.includes(option.id))
          .map(option => <SelectItem key={option.id} value={option.id}>{option.name} ({option.decision})</SelectItem>)}</SelectContent></SelectPortal>
      </Select> : <>
        {editing === undefined && <button type="button" className="btn-ghost" onClick={() => openPolicy(settings.policies.length)}>Create app-only policy</button>}
        {editing !== undefined && <div className="border-t border-white/10 pt-3">
          <AccessPolicyForm key={editing} compact initial={initial} submitLabel={draft ? 'Apply policy changes' : 'Add policy to application'}
            onCancel={() => openPolicy()} onSave={async changes => {
              const policies = [...settings.policies];
              policies[editing] = { ...draft, definition: { ...draft?.definition, ...changes } };
              stage({ ...settings, policies });
              openPolicy();
            }} />
        </div>}
      </>}
      {accessAppId && value && editing === undefined && <button type="button" className="btn-ghost" onClick={() => {
        setConfirmMode(undefined);
        onChange(undefined);
      }}>Keep current policies</button>}
    </>}
  </fieldset>;
}
