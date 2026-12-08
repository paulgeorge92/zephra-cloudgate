'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Download, LoaderCircle, Package, RefreshCw } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { getAppUpdateStatus, installAppUpdate } from '@/lib/api';
import { toast } from '@/lib/toast';
import type { AppUpdateJob, AppUpdateStatus } from '@shared/types';

function isActive(job: AppUpdateJob | null | undefined) {
  return !!job && !['completed', 'failed', 'recovery_required'].includes(job.phase);
}

export default function AppUpdates() {
  const [status, setStatus] = useState<AppUpdateStatus>();
  const [job, setJob] = useState<AppUpdateJob | null>(null);
  const [checking, setChecking] = useState(true);
  const [connectionLost, setConnectionLost] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const [starting, setStarting] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const trackedJob = useRef<AppUpdateJob | null>(null);
  const active = isActive(job);
  const release = status?.latestRelease;

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load(force = false) {
      try {
        const { data } = await getAppUpdateStatus(controller.signal, force);
        if (!data.success || !data.result) throw new Error('CloudGate could not load version information.');
        if (controller.signal.aborted) return;
        const next = data.result;
        if (isActive(trackedJob.current) && next.job?.id === trackedJob.current?.id) {
          if (next.job?.phase === 'completed') {
            toast.success(next.job.message);
            setNeedsReload(true);
          }
          if (next.job?.phase === 'failed' || next.job?.phase === 'recovery_required') toast.error(next.job.message);
        }
        trackedJob.current = next.job;
        setJob(next.job);
        setStatus(next);
        setConnectionLost(false);
      } catch {
        if (!controller.signal.aborted) setConnectionLost(true);
      } finally {
        if (!controller.signal.aborted) {
          setChecking(false);
          if (isActive(trackedJob.current)) timer = setTimeout(() => void load(), 2_000);
        }
      }
    }
    void load(refresh > 0 && !isActive(trackedJob.current));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [refresh]);

  async function install() {
    if (!confirm || starting) return;
    setStarting(true);
    try {
      const { data } = await installAppUpdate(confirm);
      if (!data.success || !data.result) throw new Error(data.message || 'CloudGate could not start the update.');
      trackedJob.current = data.result;
      setJob(data.result);
      toast.success('CloudGate update started.');
    } catch (error) {
      toast.failure(error, 'CloudGate could not confirm the update started.');
    } finally {
      setConfirm(undefined);
      setStarting(false);
      setRefresh(value => value + 1);
    }
  }

  return (
    <section id="software" className="glass-panel space-y-5 p-6 sm:p-8">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-orange-500/20 bg-orange-500/10">
          <Package className="size-5 text-orange-400" />
        </div>
        <h2 className="text-lg font-bold text-white">Software version</h2>
        <button type="button" className="btn-ghost ml-auto inline-flex items-center gap-2 text-sm disabled:opacity-50"
          disabled={checking || starting || active} onClick={() => { setChecking(true); setRefresh(value => value + 1); }}>
          <RefreshCw className={`size-4 ${checking ? 'animate-spin' : ''}`} /> Check for updates
        </button>
      </div>
      <dl className="grid gap-4 rounded-xl border border-white/10 bg-white/[0.02] p-4 sm:grid-cols-2">
        <div>
          <dt className="text-sm text-slate-400">Running version</dt>
          <dd className="mt-1 font-semibold text-white">{status ? `v${status.currentVersion}` : checking ? 'Loading…' : 'Unavailable'}</dd>
        </div>
        <div>
          <dt className="text-sm text-slate-400">Latest stable release</dt>
          <dd className="mt-1 font-semibold text-white">
            {release ? <a className="inline-flex items-center gap-1 text-orange-400 hover:underline" href={release.url} target="_blank" rel="noopener noreferrer">
              v{release.version} <ArrowUpRight className="size-4" aria-hidden="true" /><span className="sr-only">on GitHub (new tab)</span>
            </a> : checking ? 'Checking…' : 'Unavailable'}
          </dd>
        </div>
      </dl>
      {!active && !connectionLost && status?.check === 'unavailable' && <p className="text-sm text-slate-400">CloudGate could not check public releases. Try again later.</p>}
      {!active && !connectionLost && status?.check === 'current' && <p className="text-sm text-slate-400">CloudGate is up to date.</p>}
      {!active && !connectionLost && status?.check === 'available' && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-300">{status.reason || `Version ${release?.version} is available.`}</p>
          {release && status.eligible && <button type="button" className="btn-orange inline-flex items-center gap-2 text-sm" disabled={starting || checking}
            onClick={() => setConfirm(release.version)}><Download className="size-4" /> Install update</button>}
        </div>
      )}
      <div aria-live="polite" className="space-y-2">
        {job && <div className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-4 text-sm text-slate-300">
          {active && <LoaderCircle className="size-4 shrink-0 animate-spin text-orange-400" />}
          <div>
            <p className="mb-1 font-medium text-white">v{job.from} → v{job.to}</p>
            <p>{job.message}</p>
            {job.phase === 'completed' && needsReload && <button type="button" className="mt-2 text-orange-400 hover:underline" onClick={() => window.location.reload()}>Reload Settings</button>}
          </div>
        </div>}
        {connectionLost && <p className="text-sm text-amber-300">{active ? 'Waiting for CloudGate to reconnect…' : 'Could not load version information. Check again to retry.'}</p>}
      </div>
      <Modal isOpen={!!confirm} title={`Install CloudGate v${confirm ?? ''}?`} onClose={() => { if (!starting) setConfirm(undefined); }}
        footer={<div className="flex justify-end gap-3">
          <button type="button" className="btn-ghost" disabled={starting} onClick={() => setConfirm(undefined)}>Cancel</button>
          <button type="button" className="btn-orange" disabled={starting} onClick={() => void install()}>{starting ? 'Starting…' : 'Install and restart'}</button>
        </div>}>
        <p className="text-sm leading-relaxed text-slate-300">CloudGate will verify the release, then go offline while it backs up SQLite, migrates a copy, and restarts under PM2. The downtime depends on your database size. If the update fails, CloudGate will attempt to restore the previous version and database.</p>
      </Modal>
    </section>
  );
}
