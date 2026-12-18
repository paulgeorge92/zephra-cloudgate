'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { getBackgroundAnalytics, getExactBackgroundAnalytics, getBackgroundAnalyticsStatus, queueBackgroundAnalyticsRebuild,
  setBackgroundAnalyticsPaused } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';
import type { BackgroundAnalytics, GatewayLogFilters } from '@shared/types';
import type { LogNames } from './log-ui';
import { gatewayLogPolicyId } from '@shared/gateway-log-policy-id';

const offset = 330 * 60_000;
const day = 86_400_000;
function localDate(ms: number) { return new Date(ms + offset).toISOString().slice(0, 10); }
function previousDate(date: string, days: number) { return new Date(Date.parse(date + 'T00:00:00Z') - days * day).toISOString().slice(0, 10); }
function compact(value: string | bigint) { return new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(BigInt(value)); }
function bytes(value: string | bigint) {
  const amount = BigInt(value);
  return amount >= BigInt(1_073_741_824) ? `${(Number(amount) / 1_073_741_824).toFixed(2)} GiB` :
    amount >= BigInt(1_048_576) ? `${(Number(amount) / 1_048_576).toFixed(1)} MiB` : `${compact(value)} B`;
}

export default function LogBackgroundAnalytics({ filters, names }: { filters: GatewayLogFilters; names: LogNames }) {
  const [days, setDays] = useState(7);
  const [kind, setKind] = useState('attributedApplication');
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<BackgroundAnalytics | null>(null);
  const [status, setStatus] = useState<{ counts: Record<string, number>; lastPublished: unknown; lastRun: unknown;
    pausedAt: string | null; backfillInitializedAt: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [queueing, setQueueing] = useState(false);
  const dateRange = useMemo(() => {
    const today = localDate(Date.now());
    if (days === 0) return { start: previousDate(today, 1), end: today };
    const end = previousDate(today, 1);
    return { start: previousDate(end, days - 1), end };
  }, [days]);
  const unsupportedFilter = filters.actions.length > 0 || !!filters.policyId || !!filters.target;
  const load = useCallback((signal: AbortSignal) => days === 0 ?
    getExactBackgroundAnalytics({ startAt: new Date(Date.now() - day).toISOString(), endAt: new Date().toISOString(),
      kind, email: filters.email || undefined, deviceId: filters.deviceId || undefined }, signal) :
    getBackgroundAnalytics({ ...dateRange, kind, email: filters.email || undefined,
      deviceId: filters.deviceId || undefined }, signal),
  [dateRange, days, kind, filters.email, filters.deviceId]);

  useEffect(() => {
    if (unsupportedFilter) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    setData(null);
    Promise.all([load(controller.signal), getBackgroundAnalyticsStatus(controller.signal)])
      .then(([result, state]) => {
        if (!controller.signal.aborted) {
          setData(result.data.result ?? null);
          setStatus(state.data.result ?? null);
        }
      })
      .catch(error => { if (!controller.signal.aborted) toast.failure(error, 'Could not load background analytics.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [load, revision, unsupportedFilter]);

  async function rebuild() {
    setQueueing(true);
    try {
      const response = await queueBackgroundAnalyticsRebuild(dateRange.start, dateRange.end);
      requireActionSuccess(response.data, 'Could not queue analytics rebuild.');
      toast.success(`Queued ${response.data.result?.queued ?? 0} dates for background analytics.`);
      setRevision(value => value + 1);
    } catch (error) { toast.failure(error, 'Could not queue analytics rebuild.'); }
    finally { setQueueing(false); }
  }

  async function changePause() {
    if (!status) return;
    setQueueing(true);
    try {
      const paused = !status.pausedAt;
      const response = await setBackgroundAnalyticsPaused(paused);
      requireActionSuccess(response.data, 'Could not update analytics processing.');
      toast.success(paused ? 'Background analytics paused after the current date.' : 'Background analytics resumed.');
      setRevision(value => value + 1);
    } catch (error) { toast.failure(error, 'Could not update analytics processing.'); }
    finally { setQueueing(false); }
  }

  const sessions = data?.totals.filter(item => item.dataset === 'sessions') ?? [];
  const sessionCount = sessions.reduce((total, item) => total + BigInt(item.events), BigInt(0));
  const upload = sessions.reduce((total, item) => total + BigInt(item.uploadBytes), BigInt(0));
  const download = sessions.reduce((total, item) => total + BigInt(item.downloadBytes), BigInt(0));
  const knownUpload = sessions.reduce((total, item) => total + BigInt(item.uploadKnown), BigInt(0));
  const knownDownload = sessions.reduce((total, item) => total + BigInt(item.downloadKnown), BigInt(0));
  return <section aria-labelledby="background-analytics-title" className="glass-panel p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="background-analytics-title" className="text-base font-semibold text-white">Gateway activity summary</h2>
        <p className="mt-1 text-xs text-slate-400">{days === 0 ? data?.exactRange ?
          `Exact range · ${new Date(data.from).toLocaleString()} to ${new Date(data.to).toLocaleString()}` : 'Exact last 24 hours' :
          `Completed local days · ${dateRange.start} to ${dateRange.end}`} · Asia/Kolkata · Gateway observed traffic only</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <select className="input-dark min-h-11 text-sm" aria-label="Analytics date range" value={days} onChange={event => setDays(Number(event.target.value))}>
          <option value={0}>Last 24 hours</option><option value={7}>7 complete days</option><option value={30}>30 complete days</option>
        </select>
        <select className="input-dark min-h-11 text-sm" aria-label="Analytics ranking" value={kind} onChange={event => setKind(event.target.value)}>
          <option value="attributedApplication">Attributed application IDs by bytes</option>
          <option value="domain">DNS domains by events</option>
          <option value="policy">DNS policies by events</option>
        </select>
        <button type="button" className="min-h-11 rounded-lg border border-white/15 px-3 py-2 text-xs text-white hover:bg-white/5 disabled:opacity-50"
          disabled={queueing} onClick={() => void rebuild()}>{queueing ? 'Queueing…' : 'Rebuild range'}</button>
        <button type="button" className="min-h-11 rounded-lg border border-white/15 px-3 py-2 text-xs text-white hover:bg-white/5 disabled:opacity-50"
          disabled={queueing || !status} onClick={() => void changePause()}>{status?.pausedAt ? 'Resume analytics' : 'Pause analytics'}</button>
      </div>
    </div>
    {status ? <p className="mt-3 text-xs text-slate-400" role="status">
      Background dates: {status.counts.published ?? 0} published · {status.counts.dirty ?? 0} queued
      {status.counts.failed ? ` · ${status.counts.failed} failed` : ''}
      {status.pausedAt ? ' · Paused' : ''}
    </p> : null}
    {unsupportedFilter ? <p className="mt-4 text-sm text-amber-300">This summary supports member and device filters. Clear the action, policy and target filters to view it.</p> :
      loading ? <p className="mt-4 text-sm text-slate-400">Loading published analytics…</p> : data?.exactRange || data?.publishedDays ? <>
        <p className="mt-4 text-xs text-slate-400">{data.status === 'published' ? 'Complete source coverage' : data.status === 'partial' ? 'Partial coverage' : 'Unavailable'} · {data.exactRange ?
          'Computed from the exact stored event interval' : `${data.publishedDays}/${data.requestedDays} dates published · Last publish ${data.latestPublishedAt ? new Date(data.latestPublishedAt).toLocaleString() : 'none'}`}</p>
        {status?.pausedAt ? <p className="mt-2 text-xs text-amber-300">Background processing is paused. Imported logs remain available.</p> : null}
        {data.sourceChangedDuringQuery ? <p className="mt-2 text-xs text-amber-300">New logs arrived during this calculation. Refresh for a consistent result.</p> : null}
        {BigInt(data.excludedSessionRows) > BigInt(0) ? <p className="mt-2 text-xs text-amber-300">{compact(data.excludedSessionRows)} session rows had ambiguous or missing IDs and were excluded from bandwidth totals.</p> : null}
        {data.retentionTruncated ? <p className="mt-2 text-xs text-amber-300">The first selected day crosses the 365-day retention cutoff; its totals are partial.</p> : null}
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-white/10 p-3"><p className="text-xs text-slate-400">Completed sessions</p><p className="mt-1 text-xl font-semibold text-white">{compact(sessionCount.toString())}</p></div>
          <div className="rounded-xl border border-white/10 p-3"><p className="text-xs text-slate-400">Known download</p><p className="mt-1 text-xl font-semibold text-white">{bytes(download)}</p><p className="text-xs text-slate-500">{compact(knownDownload.toString())} measured sessions</p></div>
          <div className="rounded-xl border border-white/10 p-3"><p className="text-xs text-slate-400">Known upload</p><p className="mt-1 text-xl font-semibold text-white">{bytes(upload)}</p><p className="text-xs text-slate-500">{compact(knownUpload.toString())} measured sessions</p></div>
          <div className="rounded-xl border border-white/10 p-3"><p className="text-xs text-slate-400">Observed members / devices</p><p className="mt-1 text-xl font-semibold text-white">{data.activeUsers} / {data.activeDevices}</p></div>
        </div>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div><h3 className="text-sm font-medium text-white">Dataset events</h3>
            {(['dns', 'network', 'http'] as const).map(dataset => <p key={dataset} className="mt-2 flex justify-between border-b border-white/10 pb-2 text-xs text-slate-300">
              <span className="uppercase">{dataset}</span><span>{compact(data.totals.filter(item => item.dataset === dataset).reduce((n, item) => n + BigInt(item.events), BigInt(0)).toString())} · {data.sourceCoverage[dataset]}</span>
            </p>)}</div>
          <div><h3 className="text-sm font-medium text-white">{kind === 'attributedApplication' ? 'Attributed application IDs by measured bytes' : kind === 'domain' ? 'DNS domains' : 'DNS policies'}</h3>
            {data.ranking.entries.length ? data.ranking.entries.map(item => <p key={item.dimensionKey} className="mt-2 flex justify-between gap-2 border-b border-white/10 pb-2 text-xs text-slate-300">
              <span className="min-w-0 truncate">{kind === 'policy' ? names.policies.get(gatewayLogPolicyId(item.dimensionKey)) ?? item.dimensionKey : item.dimensionKey}</span><span className="shrink-0">{kind === 'attributedApplication' ? bytes((BigInt(item.uploadBytes) + BigInt(item.downloadBytes)).toString()) : compact(item.events)}</span>
            </p>) : <p className="mt-2 text-xs text-slate-400">No rankings for this range.</p>}</div>
        </div>
        {data.measurements.length ? <p className="mt-3 text-xs text-slate-400">
          {(() => { const latency = data.measurements.find(row => row.dataset === 'dns' && row.measure === 'responseTimeMs');
            const cache = data.measurements.find(row => row.dataset === 'dns' && row.measure === 'cacheHit');
            return `DNS measured response ${latency?.sampleCount && BigInt(latency.sampleCount) > BigInt(0) ?
              `${(Number(latency.sampleSum) / Number(latency.sampleCount)).toFixed(1)} ms average (${compact(latency.sampleCount)} samples)` : 'unavailable'} · ` +
              `Cache hits ${cache?.sampleCount && BigInt(cache.sampleCount) > BigInt(0) ?
                `${(Number(cache.sampleSum) / Number(cache.sampleCount) * 100).toFixed(1)}% (${compact(cache.sampleCount)} known flags)` : 'unavailable'}`;
          })()}
        </p> : null}
        {status?.counts.failed ? <p className="mt-4 text-xs text-red-300">{status.counts.failed} analytics dates need a retry.</p> : null}
      </> : <p className="mt-4 text-sm text-slate-400">No analytics have been published for this range. The background backfill may still be processing.</p>}
  </section>;
}
