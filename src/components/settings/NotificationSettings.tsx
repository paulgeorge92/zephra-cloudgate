'use client';

import { ChevronDown, History, Mail, Save, Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Select, SelectContent, SelectItem, SelectPortal, SelectTrigger } from '@/components/ui/select';
import { getSmtpConfig, saveSmtpConfig, sendSmtpTest } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';
import type { SmtpConfigData } from '@shared/types';
import AccessGrantEmails from './AccessGrantEmails';
import ServiceAlertsSettings from './ServiceAlertsSettings';
import TelegramSettings from './TelegramSettings';
import { SettingsCardHeader, SettingsResource, settingsActions, settingsCard } from './SettingsCard';

export default function NotificationSettings({ active }: { active: boolean }) {
  const [showHistory, setShowHistory] = useState(false);

  return <div className="grid items-start gap-5 lg:grid-cols-2">
    <section id="smtp" aria-labelledby="smtp-settings-heading" className={settingsCard}>
      <SettingsCardHeader id="smtp-settings-heading" title="SMTP Settings" icon={Mail} accent="border-purple-400/20 bg-purple-400/10 text-purple-300" />
      <SettingsResource load={getSmtpConfig} subject="SMTP settings">
        {config => <SmtpForm config={config} />}
      </SettingsResource>
    </section>
    <div className="grid min-w-0 gap-5">
      <TelegramSettings />
      <ServiceAlertsSettings />
    </div>
    <section aria-labelledby="access-mail-settings-heading" className={`${settingsCard} lg:col-span-2`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="access-mail-settings-heading" className="flex items-center gap-2 text-lg font-bold text-white">
          <History aria-hidden="true" className="size-5 text-slate-400" /> Access grant emails
        </h2>
        <button type="button" aria-expanded={showHistory} aria-controls="access-mail-delivery-history" onClick={() => setShowHistory(value => !value)}
          className="btn-ghost inline-flex items-center gap-2 px-3 text-sm">
          {showHistory ? 'Hide delivery history' : 'View delivery history'}
          <ChevronDown aria-hidden="true" className={`size-4 ${showHistory ? 'rotate-180' : ''}`} />
        </button>
      </div>
      <div id="access-mail-delivery-history" hidden={!showHistory}>
        {active && showHistory && <AccessGrantEmails />}
      </div>
    </section>
  </div>;
}

function SmtpForm({ config }: { config: SmtpConfigData | null }) {
  const [draft, setDraft] = useState<SmtpConfigData>({ host: '', port: 587, username: '', encryption: 'TLS', ...config, password: '' });
  const [busy, setBusy] = useState<'save' | 'test'>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy('save');
    try {
      const { data } = await saveSmtpConfig(draft);
      requireActionSuccess(data, 'Failed to save SMTP settings.');
      setDraft(current => ({ ...current, password: '' }));
      toast.success('SMTP settings saved successfully.');
    } catch (error) {
      toast.failure(error, 'Failed to save SMTP settings.');
    } finally {
      setBusy(undefined);
    }
  }

  async function test() {
    if (busy) return;
    setBusy('test');
    try {
      const { data } = await sendSmtpTest(draft);
      requireActionSuccess(data, 'CloudGate could not send the SMTP test email.');
      toast.success(`SMTP accepted the test email for ${data.result?.recipient ?? 'your administrator address'}.`);
    } catch (error) {
      toast.failure(error, 'CloudGate could not send the SMTP test email.');
    } finally {
      setBusy(undefined);
    }
  }

  return <form onSubmit={save} className="flex flex-1 flex-col" noValidate>
    <fieldset disabled={!!busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
      <label className="grid min-w-0 gap-1.5 text-sm font-medium text-white">
        SMTP Host
        <input value={draft.host} onChange={event => setDraft({ ...draft, host: event.target.value })} placeholder="smtp.example.com" className="input-glass" />
      </label>
      <label className="grid min-w-0 gap-1.5 text-sm font-medium text-white">
        Port
        <input type="number" value={draft.port} onChange={event => setDraft({ ...draft, port: Number(event.target.value) })} className="input-glass" />
      </label>
      <label className="grid min-w-0 gap-1.5 text-sm font-medium text-white">
        Username
        <input value={draft.username} onChange={event => setDraft({ ...draft, username: event.target.value })} placeholder="you@example.com" className="input-glass" />
      </label>
      <label className="grid min-w-0 gap-1.5 text-sm font-medium text-white">
        Password
        <input type="password" autoComplete="new-password" value={draft.password ?? ''} onChange={event => setDraft({ ...draft, password: event.target.value })} className="input-glass" />
      </label>
      <div className="grid min-w-0 gap-1.5 text-sm font-medium text-white">
        <span id="smtp-encryption-label">Encryption</span>
        <Select value={draft.encryption} disabled={!!busy} onValueChange={(value) => value && setDraft(current => ({ ...current, encryption: value }))}>
          <SelectTrigger aria-labelledby="smtp-encryption-label" className="w-full" />
          <SelectPortal>
            <SelectContent>
              <SelectItem value="TLS">TLS (STARTTLS)</SelectItem>
              <SelectItem value="SSL">SSL (implicit TLS)</SelectItem>
              <SelectItem value="NONE">None</SelectItem>
            </SelectContent>
          </SelectPortal>
        </Select>
      </div>
      <label className="grid min-w-0 gap-1.5 text-sm font-medium text-white">
        Sender email
        <input type="email" value={draft.sender ?? ''} onChange={event => setDraft({ ...draft, sender: event.target.value })} placeholder="Defaults to SMTP username" className="input-glass" />
      </label>
    </fieldset>
    <p className="mt-4 text-sm text-slate-400">Test emails use the values above without saving. Leave the password blank to reuse the saved password with the same connection settings.</p>
    <p className="mt-2 text-sm text-slate-400">Gateway import outcomes and weekly insights go to the local administrator.</p>
    <div className={settingsActions}>
      <button type="button" onClick={() => void test()} disabled={!!busy} className="btn-ghost inline-flex items-center gap-2 text-sm disabled:opacity-50">
        <Send aria-hidden="true" className="size-4" /> {busy === 'test' ? 'Sending…' : 'Send test email'}
      </button>
      <button type="submit" disabled={!!busy} className="btn-orange text-sm disabled:opacity-50">
        <Save aria-hidden="true" className="size-4" /> {busy === 'save' ? 'Saving…' : 'Save SMTP'}
      </button>
    </div>
  </form>;
}
