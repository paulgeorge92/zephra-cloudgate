'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity, AlertTriangle, BarChart3, CheckCircle2, ChevronRight, Clock3, Database, ExternalLink, Filter, Globe2, Layers3, Loader2, Network, RefreshCw, ShieldCheck, Users, XCircle } from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import LoadingScreen from '@/components/common/LoadingScreen';
import { getAnalyticsDetail, getAnalyticsDiagnostics, getAnalyticsEntities, getAnalyticsInternet, getAnalyticsOverview, getAnalyticsSecurity, getBackgroundAnalyticsStatus, queueBackgroundAnalyticsRebuild, runBackgroundAnalytics, setBackgroundAnalyticsPaused } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';
import type { AnalyticsAggregateValue, AnalyticsOverviewResult, AnalyticsRankingResult, AnalyticsReadinessQuery, BackgroundAnalyticsStatus } from '@shared/types';

type View = 'overview' | 'internet' | 'services' | 'family' | 'security' | 'diagnostics';
type Entity = { key?: string; id?: string; name?: string; email?: string; displayName?: string; label?: string; observed?: boolean; logoUrl?: string | null; publicUrl?: string | null; destinationUrl?: string | null };
type GenericResult = Record<string, any>;

const views: { id: View; label: string; icon: typeof BarChart3 }[] = [
  { id: 'overview', label: 'Overview', icon: BarChart3 },
  { id: 'internet', label: 'Internet activity', icon: Globe2 },
  { id: 'services', label: 'Services', icon: Layers3 },
  { id: 'family', label: 'Family', icon: Users },
  { id: 'security', label: 'Security', icon: ShieldCheck },
  { id: 'diagnostics', label: 'Network diagnostics', icon: Network },
];

const periods = [
  { value: '24h', label: 'Latest 24 hours' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: '365', label: 'Last 365 days' },
];

function count(value: string | number | bigint | null | undefined) {
  if (value === null || value === undefined || value === '') return '—';
  const numeric = typeof value === 'bigint' ? Number(value) : Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return new Intl.NumberFormat(undefined, { notation: Math.abs(numeric) >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(numeric);
}

function bytes(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === '') return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let index = 0;
  let amount = numeric;
  while (Math.abs(amount) >= 1024 && index < units.length - 1) { amount /= 1024; index += 1; }
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: amount >= 100 ? 0 : 1 }).format(amount)} ${units[index]}`;
}

function actionLabel(value: string) {
  if (value === 'Block' || value === 'blockedRule') return 'Block';
  if (value === 'Bypass' || value === 'bypassRule') return 'Bypass';
  if (value === 'Allow' || value === 'allowedRule' || value === 'allowedOnNoPolicyMatch') return 'Allow';
  return value || 'Unknown';
}

function statusCopy(status: AnalyticsOverviewResult['scope']['status']) {
  return ({ published: 'Analytics up to date', partial: 'Partial coverage', stale: 'Previous publication', unavailable: 'Analytics unavailable' })[status];
}

function statusTone(status: AnalyticsOverviewResult['scope']['status']) {
  return status === 'published' ? 'success' : status === 'unavailable' ? 'danger' : 'warning';
}

function totalFor(result: AnalyticsOverviewResult | null, dataset: string, field: 'events' | 'blocked' | 'uploadBytes' | 'downloadBytes') {
  return result?.totals.filter(row => row.dataset === dataset).reduce((sum, row) => sum + Number(row[field] || 0), 0) ?? 0;
}

function rankingFor(result: AnalyticsOverviewResult | null, dimension: string) {
  return result?.rankings.find(row => row.dimension === dimension) ?? null;
}

function published(scope: { status?: string } | null | undefined) {
  return Boolean(scope && scope.status !== 'unavailable');
}

function Card({ title, subtitle, children, className = '' }: { title: string; subtitle?: string; children: React.ReactNode; className?: string }) {
  return <section className={`analytics-card ${className}`}><div className="mb-4 flex items-start justify-between gap-3"><div><h2 className="text-base font-semibold text-white">{title}</h2>{subtitle && <p className="mt-1 text-xs text-slate-400">{subtitle}</p>}</div></div>{children}</section>;
}

function Kpi({ label, value, detail, icon: Icon }: { label: string; value: string; detail?: string; icon: typeof Activity }) {
  return <div className="analytics-kpi"><div className="flex items-start justify-between gap-3"><div><p className="text-xs font-medium text-slate-400">{label}</p><p className="mt-2 text-2xl font-semibold tabular-nums text-white">{value}</p></div><Icon aria-hidden className="h-5 w-5 text-[#f6a55c]" /></div>{detail && <p className="mt-2 text-xs text-slate-500">{detail}</p>}</div>;
}

function Empty({ title, message }: { title: string; message: string }) {
  return <div className="analytics-empty"><Database aria-hidden className="mx-auto mb-2 h-7 w-7 text-slate-500" /><p className="font-medium text-slate-200">{title}</p><p className="mt-1 text-sm text-slate-500">{message}</p></div>;
}

function BarList({ ranking, onSelect, valueMode = 'events' }: { ranking: AnalyticsRankingResult | null; onSelect: (entry: AnalyticsRankingResult['entries'][number]) => void; valueMode?: 'events' | 'bytes' | 'blocked' }) {
  if (!ranking || ranking.entries.length === 0) return <Empty title="No observations" message="There are no published values for this scope." />;
  const values = ranking.entries.map(entry => Number(valueMode === 'bytes' ? Number(entry.uploadBytes) + Number(entry.downloadBytes) : valueMode === 'blocked' ? entry.blocked : entry.events));
  const max = Math.max(...values, 1);
  return <div className="space-y-3">{ranking.entries.map((entry, index) => { const value = values[index]; return <button key={`${entry.key}-${index}`} type="button" onClick={() => onSelect(entry)} className="group block w-full text-left" aria-label={`Open ${entry.label} details`}><div className="mb-1 flex items-center justify-between gap-3 text-sm"><span className="min-w-0 truncate text-slate-200 group-hover:text-white">{entry.label}</span><span className="shrink-0 tabular-nums text-slate-400">{valueMode === 'bytes' ? bytes(value) : count(value)}</span></div><div className="h-2 overflow-hidden rounded-full bg-white/8"><div className="h-full rounded-full bg-[#3b82f6] transition-[width] duration-200 group-hover:bg-[#f6a55c]" style={{ width: `${Math.max(3, (value / max) * 100)}%` }} /></div></button>; })}</div>;
}

function Trend({ entries }: { entries: AnalyticsAggregateValue[] }) {
  if (!entries.length) return <Empty title="No trend data" message="A published time series is not available for this period." />;
  const max = Math.max(...entries.map(row => Number(row.events)), 1);
  return <div className="flex h-40 items-end gap-1 overflow-hidden rounded-lg border border-white/8 bg-[#0c0e12] p-3" role="img" aria-label="Analytics event trend"><div className="flex h-full min-w-full items-end gap-1">{entries.map((entry, index) => <div key={`${entry.key}-${entry.dataset}-${index}`} className="min-w-1 flex-1 rounded-t bg-[#3b82f6]" style={{ height: `${Math.max(3, Number(entry.events) / max * 100)}%` }} title={`${entry.key}: ${count(entry.events)} events`} />)}</div></div>;
}

function Coverage({ scope }: { scope: AnalyticsOverviewResult['scope'] }) {
  const tone = statusTone(scope.status);
  return <div className={`analytics-alert analytics-alert-${tone}`} role={scope.status === 'unavailable' ? 'alert' : 'status'}><span className="mt-0.5 shrink-0">{tone === 'success' ? <CheckCircle2 aria-hidden className="h-4 w-4" /> : tone === 'danger' ? <XCircle aria-hidden className="h-4 w-4" /> : <AlertTriangle aria-hidden className="h-4 w-4" />}</span><div><p className="font-medium">{statusCopy(scope.status)}</p><p className="mt-1 text-xs">{new Date(scope.from).toLocaleDateString()} – {new Date(new Date(scope.to).getTime() - 1).toLocaleDateString()} · {scope.timeZone} · {scope.publishedDays}/{scope.requestedDays} reporting days published</p><p className="mt-1 text-xs">Last log import: {scope.lastImportAt ? new Date(scope.lastImportAt).toLocaleString() : 'Not available'} · Last analytics publication: {scope.latestPublishedAt ? new Date(scope.latestPublishedAt).toLocaleString() : 'Not available'}</p>{scope.status !== 'published' && <p className="mt-1 text-xs">{scope.status === 'unavailable' ? 'Logs may have been imported, but no complete published analytics exists for this scope. Values are unavailable, not zero.' : 'Known values remain visible; unavailable measures are not treated as zero.'}</p>}</div></div>;
}

export default function AnalyticsPage() {
  const [view, setView] = useState<View>('overview');
  const [period, setPeriod] = useState('7');
  const [userKey, setUserKey] = useState('');
  const [deviceKey, setDeviceKey] = useState('');
  const [overview, setOverview] = useState<AnalyticsOverviewResult | null>(null);
  const [tabData, setTabData] = useState<GenericResult | null>(null);
  const [users, setUsers] = useState<Entity[]>([]);
  const [devices, setDevices] = useState<Entity[]>([]);
  const [services, setServices] = useState<Entity[]>([]);
  const [loading, setLoading] = useState(true);
  const [tabLoading, setTabLoading] = useState(false);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<GenericResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [processing, setProcessing] = useState<BackgroundAnalyticsStatus | null>(null);
  const [processingAction, setProcessingAction] = useState<'run' | 'rebuild' | 'pause' | null>(null);

  const query = useMemo<AnalyticsReadinessQuery>(() => ({ preset: period, ...(userKey ? { userKey } : {}), ...(deviceKey ? { deviceKey } : {}) }), [period, userKey, deviceKey]);

  const loadReference = useCallback(async (signal: AbortSignal) => {
    const [userResponse, deviceResponse, serviceResponse] = await Promise.all([getAnalyticsEntities({ ...query, dimension: 'user', limit: '100' }, signal), getAnalyticsEntities({ ...query, dimension: 'device', limit: '100' }, signal), getAnalyticsEntities({ ...query, dimension: 'service', limit: '100' }, signal)]);
    const userResult = userResponse.data.result as GenericResult;
    const deviceResult = deviceResponse.data.result as GenericResult;
    const serviceResult = serviceResponse.data.result as GenericResult;
    setUsers((userResult.directory ?? userResult.entries ?? []) as Entity[]);
    setDevices((deviceResult.inventory ?? deviceResult.entries ?? []) as Entity[]);
    setServices((serviceResult.configured ?? serviceResult.entries ?? []) as Entity[]);
  }, [query]);

  const load = useCallback(async (providedSignal?: AbortSignal) => {
    const ownedController = providedSignal ? undefined : new AbortController();
    const signal = providedSignal ?? ownedController!.signal;
    setLoading(true); setError('');
    try {
      const response = await getAnalyticsOverview(query, signal);
      if (!response.data.result) throw new Error('Analytics response did not include a published result.');
      setOverview(response.data.result);
      await loadReference(signal);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'Analytics could not be loaded.');
    } finally { if (!signal.aborted) setLoading(false); }
  }, [loadReference, query]);

  const loadProcessingStatus = useCallback(async (signal?: AbortSignal) => {
    try { const response = await getBackgroundAnalyticsStatus(signal); setProcessing(response.data.result ?? null); }
    catch (cause) { if (!signal?.aborted) toast.failure(cause, 'Could not load analytics processing status.'); }
  }, []);

  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load]);
  useEffect(() => { const controller = new AbortController(); void loadProcessingStatus(controller.signal); const timer = window.setInterval(() => void loadProcessingStatus(controller.signal), 10_000); return () => { controller.abort(); window.clearInterval(timer); }; }, [loadProcessingStatus]);

  useEffect(() => {
    const controller = new AbortController();
    setTabData(null); setTabLoading(view !== 'overview');
    const request = view === 'internet' ? getAnalyticsInternet(query, controller.signal) : view === 'security' ? getAnalyticsSecurity({ ...query, dataset: 'dns' }, controller.signal) : view === 'diagnostics' ? getAnalyticsDiagnostics(query, controller.signal) : Promise.resolve(null);
    request.then(response => { if (response) setTabData(response.data.result as GenericResult); }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Analytics view could not be loaded.'); }).finally(() => { if (!controller.signal.aborted) setTabLoading(false); });
    return () => controller.abort();
  }, [query, view]);

  const selectDetail = async (kind: string, entry: AnalyticsRankingResult['entries'][number]) => {
    setDetailLoading(true); setDetail({ kind, label: entry.label });
    try { const response = await getAnalyticsDetail(kind, entry.key, query); setDetail({ ...(response.data.result as GenericResult), kind, label: entry.label }); }
    catch (cause) { setDetail({ kind, label: entry.label, error: cause instanceof Error ? cause.message : 'Details could not be loaded.' }); }
    finally { setDetailLoading(false); }
  };

  async function runAnalytics() {
    setProcessingAction('run');
    try { const response = await runBackgroundAnalytics(); requireActionSuccess(response.data, 'Could not queue analytics processing.');
      const result = response.data.result; if (!result) throw new Error('The analytics worker did not return a queue status.'); toast.success(result.accepted ? `Queued ${result.queued} analytics partition${result.queued === 1 ? '' : 's'}.` : result.reason === 'paused' ? 'Analytics is paused.' : 'Analytics is already running.'); await loadProcessingStatus();
    } catch (cause) { toast.failure(cause, 'Could not queue analytics processing.'); } finally { setProcessingAction(null); }
  }

  async function rebuildAnalytics() {
    const dates = overview?.scope.periodCoverage.map(row => row.date) ?? [];
    if (!dates.length || !window.confirm(`Rebuild published analytics for ${dates[0]} through ${dates.at(-1)}? This queues an atomic replacement of those dates.`)) return;
    setProcessingAction('rebuild');
    try { const response = await queueBackgroundAnalyticsRebuild(dates[0], dates.at(-1)!); requireActionSuccess(response.data, 'Could not queue analytics rebuild.'); toast.success(`Queued ${response.data.result?.queued ?? 0} dates for rebuild.`); await loadProcessingStatus(); }
    catch (cause) { toast.failure(cause, 'Could not queue analytics rebuild.'); } finally { setProcessingAction(null); }
  }

  async function togglePause() {
    setProcessingAction('pause');
    try { const paused = !processing?.pausedAt; const response = await setBackgroundAnalyticsPaused(Boolean(paused)); requireActionSuccess(response.data, 'Could not update analytics processing.'); toast.success(paused ? 'Analytics paused after the current partition.' : 'Analytics resumed.'); await loadProcessingStatus(); }
    catch (cause) { toast.failure(cause, 'Could not update analytics processing.'); } finally { setProcessingAction(null); }
  }

  if (loading && !overview) return <LoadingScreen />;
  if (error && !overview) return <AppLayout><div className="analytics-shell"><div className="analytics-alert analytics-alert-danger" role="alert"><XCircle aria-hidden className="h-5 w-5" /><div><p className="font-medium">Unable to load analytics</p><p className="mt-1 text-sm">{error}</p><button type="button" onClick={() => void load()} className="mt-3 analytics-button analytics-button-secondary"><RefreshCw aria-hidden className="h-4 w-4" /> Retry</button></div></div></div></AppLayout>;

  const renderOverview = () => {
    const userRanking = rankingFor(overview, 'user');
    const deviceRanking = rankingFor(overview, 'device');
    const internetRanking = rankingFor(overview, 'internetApplication');
    return <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Kpi label="Gateway events" value={published(overview?.scope) ? count(totalFor(overview, 'dns', 'events') + totalFor(overview, 'network', 'events') + totalFor(overview, 'http', 'events')) : '—'} detail="DNS, HTTP and Network" icon={Activity} /><Kpi label="Blocked events" value={published(overview?.scope) ? count(totalFor(overview, 'dns', 'blocked') + totalFor(overview, 'network', 'blocked') + totalFor(overview, 'http', 'blocked')) : '—'} detail="Recorded decisions" icon={ShieldCheck} /><Kpi label="Download" value={published(overview?.scope) ? bytes(overview?.bandwidth.knownDownload) : '—'} detail="Known completed-session bytes" icon={Network} /><Kpi label="Upload" value={published(overview?.scope) ? bytes(overview?.bandwidth.knownUpload) : '—'} detail="Known completed-session bytes" icon={Network} /></div>
      <Card title="Activity trend" subtitle={`${overview?.scope.timeZone} · ${overview?.series.granularity === 'hour' ? 'Hourly' : 'Daily'} published values`}><Trend entries={overview?.series.entries ?? []} /></Card>
      <div className="grid min-w-0 gap-4 xl:grid-cols-2"><Card title="Top members" subtitle="Measured session activity"><BarList ranking={userRanking} onSelect={entry => void selectDetail('user', entry)} valueMode="bytes" /></Card><Card title="Top devices" subtitle="Measured session activity"><BarList ranking={deviceRanking} onSelect={entry => void selectDetail('device', entry)} valueMode="bytes" /></Card><Card title="Internet applications" subtitle={overview?.applicationRankingScope === 'exclusive-other-internet-sessions' ? 'Exclusive other-internet session bytes' : 'Gateway event incidence'}><BarList ranking={internetRanking} onSelect={entry => void selectDetail('internetApplication', entry)} valueMode={overview?.applicationRankingScope === 'exclusive-other-internet-sessions' ? 'bytes' : 'events'} /></Card><Card title="Traffic composition" subtitle="Exclusive completed-session buckets"><div className="space-y-2">{(overview?.composition ?? []).map(row => <div key={row.key} className="flex min-w-0 items-start justify-between gap-3 border-b border-white/8 py-2 text-sm last:border-0"><span className="min-w-0 break-words text-slate-300">{row.key === 'configured' ? 'Configured CloudGate services' : row.key === 'other:internet' ? 'Other internet traffic' : row.key === 'other:private' ? 'Other private traffic' : row.key === 'ambiguous:service' ? 'Ambiguous traffic' : 'Unclassified traffic'}</span><span className="shrink-0 tabular-nums text-slate-200">{bytes(Number(row.uploadBytes) + Number(row.downloadBytes))}</span></div>)}</div></Card></div>
    </>;
  };

  const renderInternet = () => <><div className="grid gap-3 sm:grid-cols-3"><Kpi label="Internet bytes" value={published(tabData?.scope) && tabData?.bandwidth ? bytes(Number(tabData.bandwidth.uploadBytes ?? 0) + Number(tabData.bandwidth.downloadBytes ?? 0)) : '—'} detail="Exclusive other-internet sessions" icon={Globe2} /><Kpi label="Known download" value={published(tabData?.scope) ? bytes(tabData?.bandwidth?.downloadBytes) : '—'} detail="Completed sessions" icon={Network} /><Kpi label="Known upload" value={published(tabData?.scope) ? bytes(tabData?.bandwidth?.uploadBytes) : '—'} detail="Completed sessions" icon={Network} /></div><Card title="Internet activity" subtitle="Session bandwidth is counted once"><Trend entries={(tabData?.series ?? []) as AnalyticsAggregateValue[]} /></Card><div className="grid gap-4 xl:grid-cols-2">{(tabData?.rankings ?? []).map((ranking: AnalyticsRankingResult) => <Card key={`${ranking.dimension}-${ranking.dataset}`} title={ranking.dimension === 'internetApplication' ? 'Internet applications' : ranking.dimension === 'domain' ? 'Top domains' : ranking.dimension === 'host' ? 'Top HTTP hosts' : 'Top categories'}><BarList ranking={ranking} onSelect={entry => void selectDetail(ranking.dimension, entry)} valueMode={ranking.metric === 'bytes' ? 'bytes' : 'events'} /></Card>)}</div></>;

  const renderServices = () => { const ranking = rankingFor(overview, 'service'); return <><div className="grid gap-3 sm:grid-cols-3"><Kpi label="Configured services" value={count(services.length)} detail="Local Application references" icon={Layers3} /><Kpi label="Eligible sessions" value={published(overview?.scope) ? count(overview?.bandwidth.eligibleSessions) : '—'} detail="Completed and deduplicated" icon={Network} /><Kpi label="Attribution state" value={overview?.scope.status === 'published' ? 'Published' : overview?.scope.status === 'unavailable' ? 'Unavailable' : 'Review'} detail="Historical evidence is preserved" icon={CheckCircle2} /></div><Card title="Configured CloudGate services" subtitle="Verified application attribution and session consumption"><BarList ranking={ranking} onSelect={entry => void selectDetail('service', entry)} valueMode="bytes" /></Card><div className="grid gap-4 xl:grid-cols-2">{services.map(service => <button key={service.id ?? service.key} type="button" className="analytics-entity" onClick={() => { const entry = ranking?.entries.find(row => row.applicationId === service.id || row.key === `app:${service.id}`); if (entry) void selectDetail('service', entry); }}><span className="min-w-0"><span className="block truncate font-medium text-white">{service.name ?? service.label ?? 'Unnamed service'}</span><span className="mt-1 block truncate text-xs text-slate-500">{service.publicUrl ?? service.destinationUrl ?? 'No destination metadata'}</span></span><ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-slate-500" /></button>)}</div></>; };

  const renderFamily = () => { const userRanking = rankingFor(overview, 'user'); const deviceRanking = rankingFor(overview, 'device'); return <><div className="grid gap-3 sm:grid-cols-3"><Kpi label="Active members" value={count(overview?.activeUsers)} detail="Unique published identities" icon={Users} /><Kpi label="Active devices" value={count(overview?.activeDevices)} detail="Observed provider identities" icon={Network} /><Kpi label="Directory references" value={count(users.length)} detail="Current local User records" icon={Database} /></div><div className="grid gap-4 xl:grid-cols-2"><Card title="Members" subtitle="Names resolve through the local directory"><BarList ranking={userRanking} onSelect={entry => void selectDetail('user', entry)} valueMode="bytes" /></Card><Card title="Devices" subtitle="Provider labels and observed activity"><BarList ranking={deviceRanking} onSelect={entry => void selectDetail('device', entry)} valueMode="bytes" /></Card></div><Card title="Identity resolution" subtitle="Unknown identities remain explicit"><div className="grid gap-3 sm:grid-cols-2"><div className="analytics-note"><p className="font-medium text-slate-200">Stable aggregation keys</p><p className="mt-1 text-sm text-slate-400">Historical values are keyed by provider identity, not display name.</p></div><div className="analytics-note"><p className="font-medium text-slate-200">Fallback display</p><p className="mt-1 text-sm text-slate-400">A unique nonblank User.name is shown; otherwise the recorded email is retained.</p></div></div></Card></>; };

  const renderSecurity = () => <><div className="grid gap-3 sm:grid-cols-3"><Kpi label="Blocked events" value={published(tabData?.scope) ? count((tabData?.totals ?? []).reduce((sum: number, row: any) => sum + Number(row.blocked ?? 0), 0)) : '—'} detail={`${tabData?.dataset ?? 'DNS'} source`} icon={ShieldCheck} /><Kpi label="Affected devices" value={published(tabData?.scope) ? count(tabData?.affectedDevices) : '—'} detail="Distinct observed device IDs" icon={Network} /><Kpi label="Threat evidence" value={published(tabData?.scope) ? count((tabData?.protection ?? []).reduce((sum: number, row: any) => sum + Number(row.threatCategoryBlocks ?? 0), 0)) : '—'} detail="Recorded category evidence" icon={AlertTriangle} /></div><div className="grid gap-4 xl:grid-cols-2">{(tabData?.rankings ?? []).map((ranking: AnalyticsRankingResult) => <Card key={ranking.dimension} title={`Top ${ranking.dimension}`} subtitle="Recorded Block outcomes"><BarList ranking={ranking} onSelect={entry => void selectDetail(ranking.dimension, entry)} valueMode="blocked" /></Card>)}</div></>;

  const renderDiagnostics = () => <><div className="grid gap-3 sm:grid-cols-3"><Kpi label="Measured samples" value={published(tabData?.scope) ? count((tabData?.measurements ?? []).reduce((sum: number, row: any) => sum + Number(row.sampleCount ?? 0), 0)) : '—'} detail="Published diagnostic values" icon={Activity} /><Kpi label="Published scope" value={statusCopy(tabData?.scope?.status ?? 'unavailable')} detail={tabData?.scope?.timeZone ?? 'Asia/Kolkata'} icon={Clock3} /><Kpi label="Percentiles" value="Unavailable" detail="Not part of the current engine contract" icon={AlertTriangle} /></div><Card title="Diagnostics" subtitle="Valid averages, minimums, maximums and counts only"><div className="grid gap-3 sm:grid-cols-2">{(tabData?.measurements ?? []).map((measurement: any) => <div key={`${measurement.dataset}-${measurement.measure}`} className="analytics-note"><p className="font-medium text-slate-200">{measurement.measure}</p><p className="mt-2 text-xl tabular-nums text-white">{measurement.average === null ? '—' : `${measurement.average} ms`}</p><p className="mt-1 text-xs text-slate-500">{count(measurement.sampleCount)} samples · min {measurement.minimum ? `${measurement.minimum} ms` : '—'} · max {measurement.maximum ? `${measurement.maximum} ms` : '—'}</p></div>)}</div></Card><div className="grid gap-4 xl:grid-cols-2">{(tabData?.rankings ?? []).map((ranking: AnalyticsRankingResult) => <Card key={`${ranking.dimension}-${ranking.dataset}`} title={ranking.dimension} subtitle="Published count ranking"><BarList ranking={ranking} onSelect={entry => void selectDetail(ranking.dimension, entry)} /></Card>)}</div></>;

  const content = view === 'overview' ? renderOverview() : view === 'internet' ? renderInternet() : view === 'services' ? renderServices() : view === 'family' ? renderFamily() : view === 'security' ? renderSecurity() : renderDiagnostics();
  return <AppLayout><div className="analytics-shell">
    <header className="mb-5 flex flex-wrap items-start justify-between gap-4"><div><p className="mb-2 flex items-center gap-2 text-xs font-medium text-[#f6a55c]"><BarChart3 aria-hidden className="h-4 w-4" /> Analytics</p><h1 className="text-3xl font-semibold tracking-tight text-white">Network intelligence</h1><p className="mt-2 max-w-3xl text-sm text-slate-400">Published Cloudflare Log Explorer analytics with explicit coverage and attribution state.</p></div><div className="flex flex-wrap gap-2"><button type="button" className="analytics-button analytics-button-primary" onClick={() => void runAnalytics()} disabled={processingAction !== null || processing?.pausedAt !== null}><Activity aria-hidden className="h-4 w-4" />{processingAction === 'run' ? 'Queueing…' : 'Run analytics'}</button><button type="button" className="analytics-button analytics-button-secondary" onClick={() => void rebuildAnalytics()} disabled={processingAction !== null || !overview}><Database aria-hidden className="h-4 w-4" />{processingAction === 'rebuild' ? 'Queueing…' : 'Rebuild range'}</button><button type="button" className="analytics-button analytics-button-secondary" onClick={() => void load()} disabled={loading}><RefreshCw aria-hidden className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button></div></header>
    <div className="analytics-tabs" role="tablist" aria-label="Analytics views">{views.map(({ id, label, icon: Icon }) => <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? 'is-active' : ''} onClick={() => setView(id)}><Icon aria-hidden className="h-4 w-4" />{label}</button>)}</div>
    <section className="analytics-filters" aria-label="Analytics filters"><div className="flex items-center gap-2 text-xs font-semibold text-slate-400"><Filter aria-hidden className="h-4 w-4" /> Filters</div><label><span>Reporting period</span><select value={period} onChange={event => setPeriod(event.target.value)}>{periods.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><label><span>Member</span><select value={userKey} onChange={event => { setUserKey(event.target.value); setDeviceKey(''); }}><option value="">All members</option>{users.map(user => <option key={user.key ?? user.id ?? user.email} value={user.key ?? user.id ?? ''}>{user.displayName ?? user.name ?? user.email ?? user.label ?? user.key}</option>)}</select></label><label><span>Device</span><select value={deviceKey} onChange={event => setDeviceKey(event.target.value)}><option value="">All devices</option>{devices.filter(device => !userKey || !device.key || device.observed !== false).map(device => <option key={device.key ?? device.id} value={device.key ?? ''}>{device.name ?? device.label ?? device.id ?? device.key}</option>)}</select></label><span className="analytics-range"><Clock3 aria-hidden className="h-4 w-4" />{overview ? `${new Date(overview.scope.from).toLocaleDateString()} – ${new Date(new Date(overview.scope.to).getTime() - 1).toLocaleDateString()}` : 'Loading range'}</span></section>
    {processing && <section className="analytics-note flex flex-wrap items-center justify-between gap-3" aria-label="Analytics processing status"><div><p className="text-sm font-medium text-slate-200">{processing.running ? 'Analytics processing is running' : processing.pausedAt ? 'Analytics processing is paused' : 'Analytics worker ready'}</p><p className="mt-1 text-xs text-slate-400">{processing.counts.dirty ?? 0} pending · {processing.counts.failed ?? 0} failed · {processing.counts.published ?? 0} published{processing.lastPublished?.publishedAt ? ` · Last publication ${new Date(processing.lastPublished.publishedAt).toLocaleString()}` : ''}</p>{processing.lastRun?.status === 'failed' && <p className="mt-1 text-xs text-red-300">Last run failed for {processing.lastRun.reportDate ?? 'a partition'}.</p>}</div><button type="button" className="analytics-button analytics-button-secondary" onClick={() => void togglePause()} disabled={processingAction !== null}>{processingAction === 'pause' ? 'Updating…' : processing.pausedAt ? 'Resume analytics' : 'Pause analytics'}</button></section>}{overview && <Coverage scope={overview.scope} />}{error && overview && <div className="analytics-alert analytics-alert-danger" role="alert"><XCircle aria-hidden className="h-4 w-4" /><span>{error}</span></div>}{tabLoading ? <div className="analytics-loading"><Loader2 aria-hidden className="h-5 w-5 animate-spin" /> Loading published analytics…</div> : <div className="space-y-4">{content}</div>}
    {detail && <div className="analytics-drawer-backdrop" role="presentation" onClick={() => setDetail(null)}><aside className="analytics-drawer" role="dialog" aria-modal="true" aria-labelledby="analytics-detail-title" onClick={event => event.stopPropagation()}><div className="flex items-start justify-between gap-3 border-b border-white/10 pb-4"><div><p className="text-xs text-slate-500">Analytics detail</p><h2 id="analytics-detail-title" className="mt-1 text-xl font-semibold text-white">{detail.label ?? detail.kind}</h2></div><button type="button" className="analytics-icon-button" aria-label="Close detail" onClick={() => setDetail(null)}><XCircle aria-hidden className="h-5 w-5" /></button></div>{detailLoading ? <div className="analytics-loading"><Loader2 aria-hidden className="h-5 w-5 animate-spin" /> Loading detail…</div> : detail.error ? <div className="analytics-alert analytics-alert-danger" role="alert">{detail.error}</div> : <div className="space-y-4 pt-4"><div className="grid grid-cols-2 gap-3">{(detail.totals ?? []).slice(0, 6).map((row: any) => <div key={`${row.dataset}-${row.action}`} className="analytics-note"><p className="text-xs text-slate-500">{row.dataset} · {actionLabel(row.action)}</p><p className="mt-1 text-lg tabular-nums text-white">{count(row.events)} events</p><p className="mt-1 text-xs text-slate-400">{count(row.blocked)} blocked</p></div>)}</div><p className="text-sm text-slate-400">Scope: {detail.scope?.from ? `${new Date(detail.scope.from).toLocaleDateString()} – ${new Date(new Date(detail.scope.to).getTime() - 1).toLocaleDateString()}` : 'Published analytics'}</p>{detail.managementPath && <Link className="analytics-button analytics-button-secondary" href={detail.managementPath}>Open resource <ExternalLink aria-hidden className="h-4 w-4" /></Link>}{detail.logDrilldown && <Link className="analytics-button analytics-button-primary" href="/logs">Open matching Logs <ExternalLink aria-hidden className="h-4 w-4" /></Link>}<p className="text-xs text-slate-500">Unknown, ambiguous and unverified historical attribution remains explicitly labelled by the analytics engine.</p></div>}</aside></div>}
  </div></AppLayout>;
}
