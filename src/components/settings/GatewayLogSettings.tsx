'use client';

import { Clock3, Save } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { getGatewayLogSchedule, saveGatewayLogSchedule } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';
import { formatGatewayLogTime } from '@shared/gateway-log-time';
import type { GatewayLogSchedule } from '@shared/types';

function dailyTime(expression: string) {
  const fields = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(expression);
  if (!fields || Number(fields[1]) > 59 || Number(fields[2]) > 23) return '';
  return `${fields[2].padStart(2, '0')}:${fields[1].padStart(2, '0')}`;
}

const sourceLabels = { default: 'Default schedule', environment: 'Environment schedule', saved: 'Saved in Settings' };

export default function GatewayLogSettings() {
  const [schedule, setSchedule] = useState<GatewayLogSchedule>();
  const [time, setTime] = useState('');
  const [expression, setExpression] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void getGatewayLogSchedule(controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data.success || !data.result) throw new Error('Schedule unavailable.');
      const daily = dailyTime(data.result.expression);
      setSchedule(data.result);
      setExpression(data.result.expression);
      setTime(daily || '16:36');
      setAdvanced(!daily);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError(true);
    });
    return () => controller.abort();
  }, [revision]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const [hour, minute] = time.split(':').map(Number);
    const proposed = advanced ? expression : `${minute} ${hour} * * *`;
    setSaving(true);
    try {
      const { data } = await saveGatewayLogSchedule(proposed);
      requireActionSuccess(data, 'CloudGate could not save the Gateway log schedule.');
      if (!data.result) throw new Error('CloudGate could not verify the saved schedule.');
      setSchedule(data.result);
      setExpression(data.result.expression);
      setTime(dailyTime(data.result.expression) || time);
      toast.success('Gateway log schedule saved.');
    } catch (error) {
      toast.failure(error, 'CloudGate could not save the Gateway log schedule.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section id="gateway-logs" aria-labelledby="gateway-logs-heading" className="glass-panel p-5 sm:p-8">
      <div className="mb-5 flex items-center gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-orange-400/20 bg-orange-400/10 text-orange-400"><Clock3 aria-hidden size={20} /></div>
        <div>
          <h2 id="gateway-logs-heading" className="text-lg font-bold text-white">Gateway Logs</h2>
          <p className="text-sm text-slate-400">Schedule DNS, Network, and HTTP imports in Indian Standard Time.</p>
        </div>
      </div>
      {loadError ? <div role="alert" className="text-sm text-amber-200">
        CloudGate could not load the Gateway log schedule.{' '}
        <button type="button" className="underline" onClick={() => { setLoadError(false); setRevision(value => value + 1); }}>Try again</button>
      </div> : !schedule ? <p role="status" className="text-sm text-slate-400">Loading schedule…</p> :
        <form onSubmit={save} className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid min-w-0 flex-1 gap-1.5">
              {advanced ? <>
                <label htmlFor="gateway-log-cron" className="text-sm font-medium text-white">Cron expression (IST)</label>
                <input id="gateway-log-cron" className="input-dark min-w-0 font-mono" value={expression}
                  onChange={event => setExpression(event.target.value)} disabled={saving} required maxLength={128}
                  aria-describedby="gateway-cron-fields" />
                <p id="gateway-cron-fields" className="text-xs text-slate-400">Minute, hour, day of month, month, day of week.</p>
              </> : <>
                <label htmlFor="gateway-log-time" className="text-sm font-medium text-white">Daily import time (IST)</label>
                <input type="time" id="gateway-log-time" className="input-dark w-full max-w-52 [color-scheme:dark]"
                  value={time} onChange={event => setTime(event.target.value)} required disabled={saving} />
              </>}
            </div>
            <button type="submit" className="btn-orange inline-flex items-center gap-2 px-4 py-2 text-sm disabled:opacity-50" disabled={saving}>
              <Save aria-hidden size={15} /> {saving ? 'Saving…' : 'Save schedule'}
            </button>
          </div>
          <button type="button" className="text-sm text-orange-300 underline underline-offset-4" disabled={saving}
            onClick={() => setAdvanced(value => !value)}>{advanced ? 'Use a daily time' : 'Use a cron expression'}</button>
          <p className="text-sm text-slate-400">
            {sourceLabels[schedule.source]}.{' '}
            {schedule.nextRunAt ? <>Next run <time className="text-slate-200" dateTime={schedule.nextRunAt}>{formatGatewayLogTime(schedule.nextRunAt)}</time></> :
              'No upcoming run. Save a valid schedule to resume automatic imports.'}
          </p>
        </form>}
    </section>
  );
}
