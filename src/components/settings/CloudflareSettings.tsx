'use client';

import { Cloud, Download, Save } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { getCloudflareConfig, importCloudflareData, saveCloudflareConfig } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';
import type { CloudflareConfigData } from '@shared/types';
import { SettingsCardHeader, SettingsResource, settingsActions, settingsCard } from './SettingsCard';

export default function CloudflareSettings() {
  return <section id="cloudflare" aria-labelledby="cloudflare-settings-heading" className={settingsCard}>
    <SettingsCardHeader id="cloudflare-settings-heading" title="Cloudflare Integration" icon={Cloud} accent="border-orange-400/20 bg-orange-400/10 text-orange-300" />
    <SettingsResource load={getCloudflareConfig} subject="Cloudflare settings">
      {config => <CloudflareForm config={config} />}
    </SettingsResource>
  </section>;
}

function CloudflareForm({ config }: { config: CloudflareConfigData | null }) {
  const [draft, setDraft] = useState({
    accountId: config?.accountId ?? '',
    email: config?.email ?? '',
    teamName: config?.teamName ?? '',
    globalApiKey: config?.globalApiKey ?? '',
  });
  const [busy, setBusy] = useState<'save' | 'import'>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy('save');
    try {
      const { data } = await saveCloudflareConfig({
        accountId: draft.accountId,
        email: draft.email,
        globalApiKey: draft.globalApiKey,
        teamName: draft.teamName,
      });
      requireActionSuccess(data, 'Failed to save Cloudflare configuration.');
      toast.success('Cloudflare configuration saved successfully.');
    } catch (error) {
      toast.failure(error, 'Failed to save Cloudflare configuration.');
    } finally {
      setBusy(undefined);
    }
  }

  async function importData() {
    if (busy) return;
    setBusy('import');
    try {
      const { data } = await importCloudflareData();
      requireActionSuccess(data, 'Failed to import Cloudflare data.');
      const result = data.result?.result;
      if (!result) throw new Error('CloudGate could not confirm the import result.');
      toast.success(`Import completed. Synced ${result.users} users and ${result.applications} applications.`);
    } catch (error) {
      toast.failure(error, 'Failed to import Cloudflare data.');
    } finally {
      setBusy(undefined);
    }
  }

  return <form onSubmit={save} className="flex flex-1 flex-col" noValidate>
    <fieldset disabled={!!busy} className="min-w-0 space-y-4">
      <label className="grid gap-1.5 text-sm font-medium text-white">
        Account ID
        <input value={draft.accountId} onChange={event => setDraft({ ...draft, accountId: event.target.value })} className="input-glass font-mono" />
      </label>
      <label className="grid gap-1.5 text-sm font-medium text-white">
        Cloudflare Email
        <input type="email" value={draft.email} onChange={event => setDraft({ ...draft, email: event.target.value })} className="input-glass" />
      </label>
      <label className="grid gap-1.5 text-sm font-medium text-white">
        Zero Trust Team
        <span className="input-glass flex min-w-0 items-center gap-1 focus-within:border-orange-400">
          <input value={draft.teamName} onChange={event => setDraft({ ...draft, teamName: event.target.value })} className="min-w-0 flex-1 bg-transparent outline-none" />
          <span className="text-xs text-slate-400">.cloudflareaccess.com</span>
        </span>
      </label>
      <label className="grid gap-1.5 text-sm font-medium text-white">
        Global API Key
        <input type="password" autoComplete="new-password" value={draft.globalApiKey} onChange={event => setDraft({ ...draft, globalApiKey: event.target.value })} className="input-glass font-mono" />
      </label>
    </fieldset>
    <div className={settingsActions}>
      <button type="button" onClick={() => void importData()} disabled={!!busy} className="btn-ghost inline-flex items-center gap-2 text-sm disabled:opacity-50">
        <Download aria-hidden="true" className="size-4" /> {busy === 'import' ? 'Importing…' : 'Import All'}
      </button>
      <button type="submit" disabled={!!busy} className="btn-orange text-sm disabled:opacity-50">
        <Save aria-hidden="true" className="size-4" /> {busy === 'save' ? 'Saving…' : 'Save Cloudflare'}
      </button>
    </div>
  </form>;
}
