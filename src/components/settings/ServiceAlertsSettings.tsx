'use client';

import { Activity, Save } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { ServiceAlertSettings } from '@shared/types';
import { getServiceAlertSettings, saveServiceAlertSettings } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';

const options = [
  { key: 'applicationOrigins', title: 'Published application origins', detail: 'Check the configured HTTP or HTTPS origins from CloudGate.' },
  { key: 'cloudflareTunnels', title: 'Cloudflare tunnels', detail: 'Use Cloudflare’s connection status to detect outages and recovery.' },
] as const;

export default function ServiceAlertsSettings() {
  const [saved, setSaved] = useState<ServiceAlertSettings>();
  const [draft, setDraft] = useState<ServiceAlertSettings>();
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const changed = draft && options.some(({ key }) => draft[key] !== saved?.[key]);

  useEffect(() => {
    const controller = new AbortController();
    void getServiceAlertSettings(controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data.success || !data.result) throw new Error('Service alert settings are unavailable.');
      setSaved(data.result);
      setDraft(data.result);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError(true);
    });
    return () => controller.abort();
  }, [attempt]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !changed || saving) return;
    setSaving(true);
    try {
      const { data } = await saveServiceAlertSettings(draft);
      requireActionSuccess(data, 'CloudGate could not save service alerts.');
      if (!data.result) throw new Error('CloudGate could not verify the saved service alert settings.');
      setSaved(data.result);
      setDraft(data.result);
      toast.success('Service alert settings saved.');
    } catch (error) {
      toast.failure(error, 'CloudGate could not save service alerts.');
    } finally {
      setSaving(false);
    }
  }

  return <section id="service-alerts" aria-labelledby="service-alerts-heading" className="glass-panel p-5 sm:p-8">
    <div className="mb-4 flex items-start gap-3">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-orange-400/20 bg-orange-400/10 text-orange-300">
        <Activity aria-hidden size={18} />
      </div>
      <div>
        <h2 id="service-alerts-heading" className="text-lg font-bold text-white">Service alerts</h2>
        <p className="mt-1 text-sm text-slate-400">CloudGate checks enabled services every five minutes. It alerts after three consecutive failures and again after two consecutive healthy checks.</p>
      </div>
    </div>
    {loadError ? <p role="alert" className="text-sm text-amber-200">
      CloudGate could not load service alert settings.{' '}
      <button type="button" className="underline" onClick={() => { setLoadError(false); setAttempt(value => value + 1); }}>Try again</button>
    </p> : !draft ? <p role="status" className="text-sm text-slate-400">Loading service alert settings…</p> :
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2">
          {options.map(({ key, title, detail }) => <label key={key}
            className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/3 p-3">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-orange-400" checked={draft[key]} disabled={saving}
              onChange={event => setDraft({ ...draft, [key]: event.target.checked })} />
            <span>
              <span className="block text-sm font-semibold text-white">{title}</span>
              <span className="mt-1 block text-xs text-slate-400">{detail}</span>
            </span>
          </label>)}
        </div>
        <p className="text-xs text-slate-400">Alerts appear in CloudGate and go to the administrator by email and to Telegram when configured.</p>
        <button type="submit" disabled={saving || !changed}
          className="btn-orange inline-flex items-center gap-2 px-3 py-2 text-sm disabled:opacity-50">
          <Save aria-hidden size={15} /> {saving ? 'Saving…' : 'Save service alerts'}
        </button>
      </form>}
  </section>;
}
