'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Save, Send } from 'lucide-react';
import type { TelegramSettings as SavedTelegram } from '@shared/types';
import { getTelegramSettings, removeTelegramSettings, saveTelegramSettings, sendTelegramTest } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';
import { settingsCard } from './SettingsCard';

export default function TelegramSettings({ onboarding = false }: { onboarding?: boolean }) {
  const [settings, setSettings] = useState<SavedTelegram>();
  const [chatId, setChatId] = useState('');
  const [token, setToken] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<'saving' | 'testing' | 'removing'>();
  const [confirmRemoval, setConfirmRemoval] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void getTelegramSettings(controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data.success || !data.result) throw new Error('Telegram settings are unavailable.');
      setSettings(data.result);
      setChatId(data.result.chatId);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError(true);
    });
    return () => controller.abort();
  }, [revision]);

  const canSend = !!chatId.trim() && (!!token.trim() || settings?.tokenConfigured);
  const changed = chatId.trim() !== settings?.chatId || !!token.trim();
  const draft = { chatId, token };

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy('saving');
    try {
      const { data } = await saveTelegramSettings(draft);
      requireActionSuccess(data, 'CloudGate could not save Telegram settings.');
      if (!data.result) throw new Error('CloudGate could not verify the saved Telegram settings.');
      setSettings(data.result);
      setChatId(data.result.chatId);
      setToken('');
      toast.success('Telegram settings saved.');
    } catch (error) {
      toast.failure(error, 'CloudGate could not save Telegram settings.');
    } finally {
      setBusy(undefined);
    }
  }

  async function test() {
    setBusy('testing');
    try {
      const { data } = await sendTelegramTest(draft);
      requireActionSuccess(data, 'CloudGate could not send the Telegram test.');
      toast.success('Telegram accepted the test message.');
    } catch (error) {
      toast.failure(error, 'CloudGate could not send the Telegram test.');
    } finally {
      setBusy(undefined);
    }
  }

  async function remove() {
    setBusy('removing');
    try {
      const { data } = await removeTelegramSettings();
      requireActionSuccess(data, 'CloudGate could not remove Telegram settings.');
      if (!data.result) throw new Error('CloudGate could not verify the removal.');
      setSettings(data.result);
      setChatId('');
      setToken('');
      setConfirmRemoval(false);
      toast.success('Telegram settings removed.');
    } catch (error) {
      toast.failure(error, 'CloudGate could not remove Telegram settings.');
    } finally {
      setBusy(undefined);
    }
  }

  return <section id="telegram" aria-labelledby="telegram-settings-heading" className={onboarding
    ? 'mt-6 max-w-2xl rounded-xl border border-white/10 bg-white/3 p-4'
    : settingsCard}>
    <div className={onboarding ? 'mb-4 flex items-start gap-3' : 'mb-5 flex items-center gap-3 border-b border-white/10 pb-4'}>
      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-sky-400/20 bg-sky-400/10 text-sky-300">
        <Send aria-hidden size={18} />
      </div>
      <div>
        <h2 id="telegram-settings-heading" className={onboarding ? 'text-lg font-bold text-white' : 'text-lg font-bold text-white sm:text-xl'}>Telegram</h2>
        {onboarding && <p className="mt-1 text-sm text-slate-400">Optional notifications for Gateway imports and weekly insights every Monday at 18:00 IST.</p>}
      </div>
    </div>
    {!onboarding && <p className="mb-4 text-sm text-slate-400">Optional notifications for Gateway imports and weekly insights every Monday at 18:00 IST.</p>}
    {loadError ? <p role="alert" className="text-sm text-amber-200">
      CloudGate could not load Telegram settings.{' '}
      <button type="button" className="underline" onClick={() => { setLoadError(false); setRevision(value => value + 1); }}>Try again</button>
    </p> : !settings ? <p role="status" className="text-sm text-slate-400">Loading Telegram settings…</p> :
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <label className="grid gap-1.5 text-xs font-semibold text-white">
            Bot token
            <input type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="new-password"
              maxLength={128} disabled={!!busy} className="input-glass min-w-0"
              placeholder={settings.tokenConfigured ? 'Saved token' : 'Enter token from BotFather'} />
          </label>
          <label className="grid gap-1.5 text-xs font-semibold text-white">
            Chat ID or channel username
            <input value={chatId} onChange={event => setChatId(event.target.value)} disabled={!!busy} className="input-glass min-w-0"
              placeholder="Chat ID or @channel" autoComplete="off" maxLength={33} />
          </label>
        </div>
        <p className="text-xs text-slate-400">Start a private chat with the bot, or give it permission to post in your group or channel.</p>
        <div className={`flex flex-wrap gap-2 ${onboarding ? '' : 'justify-end'}`}>
          <button type="submit" disabled={!!busy || !canSend || !changed}
            className="btn-orange inline-flex items-center gap-2 px-3 py-2 text-sm disabled:opacity-50">
            <Save aria-hidden size={15} /> {busy === 'saving' ? 'Saving…' : 'Save Telegram'}
          </button>
          <button type="button" onClick={test} disabled={!!busy || !canSend}
            className="btn-ghost inline-flex items-center gap-2 px-3 py-2 text-sm disabled:opacity-50">
            <Send aria-hidden size={15} /> {busy === 'testing' ? 'Sending…' : 'Send test message'}
          </button>
          {settings.tokenConfigured && <button type="button" onClick={() => setConfirmRemoval(true)} disabled={!!busy}
            className="btn-ghost px-3 py-2 text-sm text-rose-300 disabled:opacity-50">Remove Telegram</button>}
        </div>
        {confirmRemoval && <div className="space-y-2 rounded-lg border border-rose-400/20 px-3 py-2">
          <p className="text-sm text-rose-200">Remove the saved bot token and chat?</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!!busy} onClick={() => setConfirmRemoval(false)} className="btn-ghost px-3 py-2 text-sm">Cancel</button>
            <button type="button" disabled={!!busy} onClick={remove} className="btn-ghost px-3 py-2 text-sm text-rose-300">
              {busy === 'removing' ? 'Removing…' : 'Confirm removal'}
            </button>
          </div>
        </div>}
      </form>}
  </section>;
}
