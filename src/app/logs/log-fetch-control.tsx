'use client';

import { CalendarDays, RefreshCw, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cancelGatewayLogRun, getGatewayLogManualRangeLimits, getGatewayLogRun, startGatewayLogRun } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';
import type { GatewayLogManualRange, GatewayLogManualRangeLimits, GatewayLogRun } from '@shared/types';

export default function LogFetchControl({ onFinished }: { onFinished: () => void }) {
  const [run, setRun] = useState<GatewayLogRun | null>(null);
  const [starting, setStarting] = useState(false);
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [revision, setRevision] = useState(0);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [limits, setLimits] = useState<GatewayLogManualRangeLimits | null>(null);
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [sendingCancel, setSendingCancel] = useState(false);
  const followed = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const { data } = await getGatewayLogRun(controller.signal);
        if (controller.signal.aborted) return;
        requireActionSuccess(data, 'Could not check the import status.');
        const current = data.result ?? null;
        setStatusUnavailable(false);
        setRun(current);
        if (current?.status === 'running' || current?.status === 'cancelling') {
          followed.current = current.id;
          timer = setTimeout(check, 2500);
        } else if (followed.current) {
          if (current?.id === followed.current) {
            if (current.status === 'success' || current.status === 'cancelled') toast.success(current.message);
            else if (current.status === 'partial' || current.status === 'failed') toast.error(current.message);
          } else {
            toast.error('CloudGate could not verify the outcome of the previous import.');
          }
          followed.current = null;
          onFinished();
        }
      } catch {
        if (controller.signal.aborted) return;
        setStatusUnavailable(true);
        if (followed.current) timer = setTimeout(check, 5000);
      }
    }
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [onFinished, revision]);

  async function openRange() {
    if (rangeOpen) { setRangeOpen(false); return; }
    try {
      const { data } = await getGatewayLogManualRangeLimits();
      requireActionSuccess(data, 'Could not load the available Log Explorer dates.');
      if (!data.result) throw new Error('Could not load the available Log Explorer dates.');
      setLimits(data.result);
      setThrough(data.result.latestDate);
      setFrom(data.result.latestDate);
      setRangeOpen(true);
    } catch (error) { toast.failure(error, 'Could not load the available Log Explorer dates.'); }
  }

  async function fetchNow(range?: GatewayLogManualRange) {
    setStarting(true);
    try {
      const { data } = await startGatewayLogRun(range);
      requireActionSuccess(data, 'Could not start the Gateway log import.');
      if (!data.result?.run) throw new Error('Gateway import is unavailable. Try again shortly.');
      const current = data.result.run;
      if (range && !data.result.started) toast.error('Another import is running. The selected date range was not queued; retry it when that import finishes.');
      if (range && data.result.started) setRangeOpen(false);
      followed.current = current.id;
      setRun(current);
      setRevision(value => value + 1);
    } catch (error) {
      toast.failure(error, 'CloudGate could not start the Gateway log import.');
      setRevision(value => value + 1);
    } finally {
      setStarting(false);
    }
  }

  async function cancelImport() {
    if (!run || run.status !== 'running') return;
    setSendingCancel(true);
    try {
      const { data } = await cancelGatewayLogRun(run.id);
      requireActionSuccess(data, 'Could not cancel the log import.');
      if (!data.result) throw new Error('Could not confirm the cancellation request.');
      setRun(data.result);
      setConfirmCancel(false);
      setRevision(value => value + 1);
    } catch (error) {
      toast.failure(error, 'CloudGate could not cancel the log import.');
      setRevision(value => value + 1);
    } finally { setSendingCancel(false); }
  }

  const running = run?.status === 'running' || run?.status === 'cancelling';
  const rangeDays = from && through ? Math.round((Date.parse(`${through}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1 : 0;
  const rangeValid = Boolean(limits && from && through && from >= limits.earliestDate && through <= limits.latestDate && rangeDays >= 1 && rangeDays <= limits.maxDays);
  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-orange inline-flex items-center gap-2 px-4 py-2 text-sm disabled:opacity-50"
          disabled={starting || running} onClick={() => void fetchNow()}>
          <RefreshCw aria-hidden size={15} className={starting || running ? 'animate-spin' : undefined} />
          {starting ? 'Starting import…' : running ? 'Fetching logs…' : 'Fetch now'}
        </button>
        <button type="button" className="btn-ghost inline-flex items-center gap-2 px-4 py-2 text-sm disabled:opacity-50"
          disabled={starting || running} aria-expanded={rangeOpen} onClick={() => void openRange()}>
          <CalendarDays aria-hidden size={15} /> Fetch date range
        </button>
        {run?.status === 'running' && <button type="button" className="btn-ghost inline-flex items-center gap-2 px-4 py-2 text-sm text-rose-300 disabled:opacity-50"
          disabled={sendingCancel} onClick={() => setConfirmCancel(true)}><Square aria-hidden size={13} /> Cancel import</button>}
      </div>
      {confirmCancel && run?.status === 'running' && <div className="w-full max-w-md rounded-xl border border-rose-400/25 bg-rose-400/5 p-4 text-sm" role="group" aria-label="Confirm log import cancellation">
        <p className="text-white">Stop this import? Records already saved will remain. Unfinished days will be marked cancelled; a selected range will not resume automatically.</p>
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" className="btn-ghost px-3 py-2 text-xs" disabled={sendingCancel} onClick={() => setConfirmCancel(false)}>Keep running</button>
          <button type="button" className="btn-ghost border-rose-400/30 px-3 py-2 text-xs text-rose-200 disabled:opacity-50" disabled={sendingCancel}
            onClick={() => void cancelImport()}>{sendingCancel ? 'Stopping…' : 'Yes, cancel import'}</button>
        </div>
      </div>}
      {rangeOpen && limits && <form className="w-full max-w-md rounded-xl border border-white/10 bg-[#141414] p-4 shadow-lg"
        onSubmit={event => { event.preventDefault(); if (rangeValid) void fetchNow({ from, through }); }}>
        <p className="mb-3 text-sm font-semibold text-white">Import Log Explorer dates</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-slate-300">From (IST)
            <input className="input-dark mt-1 w-full scheme-dark" type="date" value={from} min={limits.earliestDate} max={limits.latestDate}
              onChange={event => setFrom(event.target.value)} required />
          </label>
          <label className="text-xs text-slate-300">Through (IST)
            <input className="input-dark mt-1 w-full scheme-dark" type="date" value={through} min={from || limits.earliestDate} max={limits.latestDate}
              onChange={event => setThrough(event.target.value)} required />
          </label>
        </div>
        <p className="mt-2 text-xs text-slate-400">Inclusive IST dates, up to {limits.maxDays} days. Configured lookback: {limits.earliestDate} to {limits.latestDate}. Dataset activation may limit older coverage. The four datasets import in the background.</p>
        {rangeDays > limits.maxDays && <p className="mt-1 text-xs text-amber-300">Choose no more than {limits.maxDays} days.</p>}
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" className="btn-ghost px-3 py-2 text-xs" onClick={() => setRangeOpen(false)}>Cancel</button>
          <button type="submit" className="btn-orange px-3 py-2 text-xs disabled:opacity-50" disabled={!rangeValid || starting || running}>Start import</button>
        </div>
      </form>}
      {running && <p role="status" className="text-xs text-slate-400">
        {statusUnavailable ? 'Checking import status again shortly.' :
          run?.status === 'cancelling' ? 'Stopping the import and saving its cancellation status…' :
            `${run.trigger === 'manual' ? 'Manual' : 'Scheduled'} import in progress. ${run.progress ? `${run.progress.completed}/${run.progress.total} dataset days verified; ${run.progress.storedRecords}/${run.progress.sourceRecords} records matched; ${run.progress.failed} need retry; ${run.progress.gaps} have source gaps. ` : ''}Fetch controls will be available when it finishes.`}
      </p>}
    </div>
  );
}
