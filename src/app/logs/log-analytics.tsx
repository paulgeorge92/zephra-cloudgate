'use client';

import { Activity, Globe2, Network, ShieldBan, Waypoints } from 'lucide-react';
import { useCallback, useEffect, useState, type KeyboardEvent } from 'react';
import { getGatewayLogAnalytics, getGatewayLogTotals } from '@/lib/api';
import { formatGatewayLogTime } from '@shared/gateway-log-time';
import {
  gatewayLogActions, type GatewayLogAction, type GatewayLogAnalytics, type GatewayLogAnalyticsBucket,
  type GatewayLogCategoryAnalytics, type GatewayLogFilters, type GatewayLogRangeDays, type GatewayLogRanking,
  type GatewayLogTotals, type GatewayLogView, type RequestResponse,
} from '@shared/types';
import { actionColors, countryName, drilldownKind, drilldownName, LogError, logCounts, logLabels, type LogDrilldown, type LogNames } from './log-ui';

const trafficLabels = { dns: 'DNS queries', network: 'Network sessions', http: 'HTTP requests' };
const seriesColors = { dns: '#fb923c', network: '#a78bfa', http: '#38bdf8' };
const trafficIcons = { dns: Globe2, network: Network, http: Waypoints };
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
const dayTick = new Intl.DateTimeFormat('en-IN', { month: 'short', day: 'numeric', timeZone: 'Asia/Kolkata' });
const hourTick = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' });

function bucketTotal(bucket: GatewayLogAnalyticsBucket) {
  return Object.values(bucket.actions).reduce((total, count) => total + count, 0);
}

function actionTotal(series: GatewayLogCategoryAnalytics, action: GatewayLogAction) {
  return series.buckets.reduce((total, bucket) => total + (bucket.actions[action] ?? 0), 0);
}

function Sparkline({ buckets, color }: { buckets: GatewayLogAnalyticsBucket[]; color: string }) {
  if (buckets.length < 2 || !buckets.some(bucketTotal)) return null;
  const max = Math.max(...buckets.map(bucketTotal));
  return <svg aria-hidden className="h-6 w-20 shrink-0" viewBox="0 0 100 24" preserveAspectRatio="none">
    <path d={linePath(buckets, max, 24)} stroke={color} fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
  </svg>;
}

function linePath(buckets: GatewayLogAnalyticsBucket[], max: number, height: number) {
  let previous = false;
  return buckets.map((bucket, index) => {
    const count = bucketTotal(bucket);
    if (!count && bucket.coverage !== 'complete') {
      previous = false;
      return '';
    }
    const x = (index + 0.5) * 100 / buckets.length;
    const y = height - count / max * (height - 1) - 0.5;
    const command = `${previous ? 'L' : 'M'}${x},${y}`;
    previous = true;
    return command + 'h0.01';
  }).join(' ');
}

function Metrics({ totals, series, onSelect }: {
  totals: GatewayLogTotals; series?: GatewayLogCategoryAnalytics[]; onSelect: (view: GatewayLogView) => void;
}) {
  const total = totals.categories.reduce((sum, item) => sum + item.total, 0);
  const blocked = totals.categories.reduce((sum, item) => sum + item.blocked, 0);
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
    {totals.categories.map(({ category, total }) => {
      const Icon = trafficIcons[category];
      const buckets = series?.find(item => item.category === category)?.buckets;
      return <button key={category} type="button" onClick={() => onSelect(category)}
        className="glass-panel flex items-end justify-between gap-1 text-left hover:border-orange-400/40 focus-visible:outline-2 focus-visible:outline-orange-400">
        <span className="block px-4 py-4">
          <span className="mb-1 flex items-center gap-2 text-xs font-medium text-slate-400">
            <Icon aria-hidden size={15} style={{ color: seriesColors[category] }} />{trafficLabels[category]}
          </span>
          <strong className="block text-2xl tabular-nums text-white">{logCounts.format(total)}</strong>
        </span>
        {buckets && <span className="mb-5 mr-3 hidden sm:block"><Sparkline buckets={buckets} color={seriesColors[category]} /></span>}
      </button>;
    })}
    <div className="glass-panel px-4 py-4">
      <div className="mb-1 flex items-center gap-2 text-xs font-medium text-slate-400"><ShieldBan aria-hidden size={15} className="text-rose-300" /> Gateway blocks</div>
      <div className="flex flex-wrap items-baseline gap-2">
        <strong className="text-2xl tabular-nums text-white">{logCounts.format(blocked)}</strong>
        {total > 0 && <span className="text-xs tabular-nums text-rose-300">{(100 * blocked / total).toFixed(1)}% of events</span>}
      </div>
    </div>
  </div>;
}

function chartMax(series: GatewayLogCategoryAnalytics[]) {
  const peak = Math.max(4, ...series.flatMap(item => item.buckets.map(bucketTotal)));
  const step = 10 ** Math.floor(Math.log10(peak / 4));
  return Math.ceil(peak / (step * 4)) * step * 4;
}

function Chart({ data, overview, days }: { data: GatewayLogAnalytics; overview: boolean; days: GatewayLogRangeDays }) {
  const [selected, setSelected] = useState<number>();
  const { series } = data;
  const first = series[0];
  const buckets = first.buckets;
  if (!buckets.length) return null;
  const max = chartMax(series);
  const formatter = days === 1 ? hourTick : dayTick;
  const position = selected ?? buckets.length - 1;
  const active = buckets[position];
  const activeActions = gatewayLogActions.filter(action => ['Allow', 'Block'].includes(action) || actionTotal(first, action) > 0);
  const incomplete = series.some(item => item.buckets.some(bucket => bucket.coverage !== 'complete'));

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = Math.max(0, Math.min(buckets.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)));
    (event.currentTarget.parentElement?.children[next] as HTMLButtonElement | undefined)?.focus();
  }

  return <section aria-label={overview ? 'Gateway traffic trend' : `${logLabels[first.category]} traffic by action`}
    className="glass-panel min-w-0 p-4 sm:p-5">
    <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold text-white">
          <Activity aria-hidden size={17} className="text-orange-400" /> {overview ? 'Gateway traffic trend' : `${logLabels[first.category]} traffic by action`}
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          {formatGatewayLogTime(data.from)} to {formatGatewayLogTime(data.to)}
        </p>
      </div>
      {!overview && <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <strong className="text-2xl tabular-nums text-white">{logCounts.format(first.total)}</strong>
        <span className="text-xs text-slate-400">Imported {trafficLabels[first.category].toLowerCase()}</span>
      </div>}
    </div>
    <ul className="mb-5 flex flex-wrap gap-x-4 gap-y-2 text-xs text-slate-300">
      {overview ? series.map(item => <li key={item.category} className="flex items-center gap-1.5">
        <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: seriesColors[item.category] }} />
        {trafficLabels[item.category]}
      </li>) : activeActions.map(action => <li key={action} className="flex items-center gap-1.5">
        <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: actionColors[action] }} />{action}
        <strong className="tabular-nums text-white">{logCounts.format(actionTotal(first, action))}</strong>
      </li>)}
    </ul>
    <div className="grid grid-cols-[2.8rem_minmax(0,1fr)] gap-x-2">
      <div aria-hidden className="relative h-52 text-right text-[10px] tabular-nums text-slate-400 sm:h-64">
        {[1, 0.75, 0.5, 0.25, 0].map(tick => <span key={tick} className="absolute right-0 -translate-y-1/2"
          style={{ top: `${(1 - tick) * 100}%` }}>{compact.format(max * tick)}</span>)}
      </div>
      <div className="relative h-52 border-b border-white/10 sm:h-64">
        {[0, 25, 50, 75].map(tick => <div aria-hidden key={tick} className="pointer-events-none absolute inset-x-0 border-t border-dashed border-white/12" style={{ top: `${tick}%` }} />)}
        <div className="absolute inset-0 flex" aria-hidden>
          {buckets.map((bucket, index) => {
            const gap = series.some(item => item.buckets[index].coverage !== 'complete');
            return <div key={bucket.from} className={`relative flex-1 ${gap ? 'bg-white/4' : ''}`}>
              {!overview && <div className="absolute inset-x-[16%] bottom-0 flex h-full flex-col-reverse">
                {activeActions.map(action => <span key={action} style={{
                  height: `${(bucket.actions[action] ?? 0) / max * 100}%`,
                  backgroundColor: actionColors[action],
                }} />)}
              </div>}
            </div>;
          })}
        </div>
        {overview && <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
          {series.map(item => <path key={item.category} d={linePath(item.buckets, max, 100)} fill="none" stroke={seriesColors[item.category]}
            strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
        </svg>}
        <div className="absolute inset-0 flex">
          {buckets.map((bucket, index) => <button key={bucket.from} type="button" tabIndex={position === index ? 0 : -1}
            className={`flex-1 focus-visible:outline-2 focus-visible:outline-orange-300 ${selected === index ? 'border-x border-white/20 bg-white/7' : ''}`}
            aria-label={`Inspect traffic at ${formatGatewayLogTime(bucket.from)}`} onMouseEnter={() => setSelected(index)}
            onClick={() => setSelected(index)} onFocus={() => setSelected(index)} onKeyDown={event => navigate(event, index)} />)}
        </div>
      </div>
      <div aria-hidden />
      <div aria-hidden className="relative mb-3 mt-2 h-4 text-[10px] text-slate-400">
        {buckets.filter((_, index) => index === 0 || index === buckets.length - 1 ||
          (index % Math.ceil(buckets.length / 5) === 0 && index < buckets.length - Math.ceil(buckets.length / 7)))
          .map(bucket => {
            const index = buckets.indexOf(bucket);
            const x = index / Math.max(1, buckets.length - 1) * 100;
            return <span key={bucket.from} className="absolute whitespace-nowrap"
              style={{ left: `${x}%`, transform: `translateX(-${x}%)` }}>{formatter.format(new Date(bucket.from))}</span>;
          })}
      </div>
    </div>
    <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg border border-white/8 bg-white/3 px-3 py-2 text-xs text-slate-300" aria-live="polite">
      <span className="font-medium text-white">{formatGatewayLogTime(active.from)}</span>
      {overview ? series.map(item => <span key={item.category}>{logLabels[item.category]}{' '}
        {bucketTotal(item.buckets[position]) || item.buckets[position].coverage === 'complete' ?
          logCounts.format(bucketTotal(item.buckets[position])) : '—'}</span>) :
        activeActions.map(action => <span key={action}>{action}{' '}
          {active.actions[action] !== undefined || active.coverage === 'complete' ? logCounts.format(active.actions[action] ?? 0) : '—'}</span>)}
      {series.some(item => item.buckets[position].coverage !== 'complete') && <span className="text-amber-200">Import coverage incomplete</span>}
    </div>
    {incomplete && <p className="mt-2 text-xs text-slate-400">Shaded intervals indicate incomplete or unverified import coverage.</p>}
  </section>;
}

function rankingTitle({ kind, category }: GatewayLogRanking, overview: boolean) {
  switch (kind) {
    case 'target': return { dns: 'Top DNS names', network: 'Top network destinations', http: 'Top HTTP hosts' }[category];
    case 'blockedTarget': return { dns: 'Top blocked DNS names', network: 'Top blocked destinations', http: 'Top blocked HTTP hosts' }[category];
    case 'blockedUser': return overview ? 'Top users by blocked DNS queries' : 'Top blocked users';
    case 'device': return overview ? 'Top devices by DNS queries' : 'Top devices';
    case 'country': return overview ? 'Top source countries for DNS' : 'Top source countries';
    case 'policy': return overview ? `Top blocking ${logLabels[category]} policies` : 'Top blocking policies';
    case 'uniqueHttpHosts': return 'Top users by unique allowed HTTP hosts';
  }
}

function Ranking({ ranking, names, overview, onDrilldown }: {
  ranking: GatewayLogRanking; names: LogNames; overview: boolean; onDrilldown: (selection: LogDrilldown) => void;
}) {
  const { category, kind } = ranking;
  const peak = ranking.entries[0]?.count ?? 1;
  const palette = ['#fb923c', '#38bdf8', '#a78bfa', '#2dd4bf', '#fbbf24'];
  return <article className="glass-panel min-w-0 p-4">
    <h3 className="mb-3 text-sm font-semibold text-white">{rankingTitle(ranking, overview)}</h3>
    {!ranking.entries.length ? <p className="text-xs text-slate-400">No matching events in this range.</p> :
      <ol className="space-y-1">{ranking.entries.map(({ value, count }, index) => {
        const name = kind === 'country' ? countryName(value) : drilldownName(kind, value, names);
        const entry = <>
          <span className="mb-1 flex min-w-0 justify-between gap-3 text-xs">
            <span className="min-w-0 break-words text-slate-200">{name}</span>
            <span className="shrink-0 tabular-nums text-slate-400">{logCounts.format(count)}</span>
          </span>
          <span className="block h-1 rounded-full bg-white/8" aria-hidden>
            <span className="block h-full rounded-full" style={{ width: `${count / peak * 100}%`, backgroundColor: palette[index] }} />
          </span>
        </>;
        return <li key={value}>
          {drilldownKind(kind) ? <button type="button"
            className="w-full rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/8 focus-visible:outline-2 focus-visible:outline-orange-400"
            aria-label={`Filter ${logLabels[category]} events by ${name}, ${logCounts.format(count)} events`}
            onClick={() => onDrilldown({ kind, category, value })}>{entry}</button> :
            <div className="px-2 py-1.5">{entry}</div>}
        </li>;
      })}</ol>}
  </article>;
}

const overviewOrder = [
  'dns:target', 'dns:blockedTarget', 'network:target', 'http:target', 'http:uniqueHttpHosts',
  'dns:policy', 'dns:blockedUser', 'dns:device', 'dns:country',
] as const;

function useAnalyticsSection<T>(load: (signal: AbortSignal) => Promise<{ data: RequestResponse<T> }>, enabled: boolean) {
  const [data, setData] = useState<T | 'error'>();
  const [settled, setSettled] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void load(controller.signal).then(({ data: response }) => {
      if (!controller.signal.aborted) setData(response.success && response.result ? response.result : 'error');
    }).catch(() => {
      if (!controller.signal.aborted) setData('error');
    }).finally(() => {
      if (!controller.signal.aborted) setSettled(true);
    });
    return () => controller.abort();
  }, [enabled, load, revision]);
  return { data, settled, retry: () => { setData(undefined); setRevision(value => value + 1); } };
}

export default function LogAnalytics({ view, days, until, filters, names, onSelect, onDrilldown, activityReady }: {
  view: GatewayLogView; days: GatewayLogRangeDays; until: number; filters: GatewayLogFilters; names: LogNames;
  onSelect: (view: GatewayLogView) => void; activityReady: boolean;
  onDrilldown: (selection: LogDrilldown) => void;
}) {
  const overview = view === 'overview';
  const loadTotals = useCallback((signal: AbortSignal) => getGatewayLogTotals(days, until, signal, filters), [days, until, filters]);
  const loadSeries = useCallback((signal: AbortSignal) => getGatewayLogAnalytics(view, 'series', days, until, signal, filters),
    [view, days, until, filters]);
  const loadRankings = useCallback((signal: AbortSignal) => getGatewayLogAnalytics(view, 'rankings', days, until, signal, filters),
    [view, days, until, filters]);
  const totals = useAnalyticsSection(loadTotals, overview);
  const trend = useAnalyticsSection(loadSeries, overview ? totals.settled : activityReady);
  const rankingSection = useAnalyticsSection(loadRankings, trend.settled);
  const series = trend.data && trend.data !== 'error' ? trend.data : undefined;
  const rankings = rankingSection.data && rankingSection.data !== 'error' ? rankingSection.data.rankings : undefined;
  const orderedRankings = overview ? overviewOrder.flatMap(key => rankings?.filter(item => `${item.category}:${item.kind}` === key) ?? []) : rankings;

  return <>
    {overview && (totals.data === 'error' ? <LogError message="CloudGate could not load Gateway traffic totals." retry={totals.retry} /> : totals.data
      ? <Metrics totals={totals.data} series={series?.series} onSelect={onSelect} />
      : <p role="status" className="glass-panel p-5 text-sm text-slate-400">Loading Gateway traffic totals…</p>)}
    {trend.data === 'error' ? <LogError message="CloudGate could not load the Gateway traffic chart." retry={trend.retry} /> : series
      ? <Chart data={series} overview={overview} days={days} />
      : <p role="status" className="glass-panel p-5 text-sm text-slate-400">Loading Gateway traffic chart…</p>}
    {rankingSection.data === 'error' ? <LogError message="CloudGate could not load Gateway rankings." retry={rankingSection.retry} /> : orderedRankings
      ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {orderedRankings.map(ranking => <Ranking key={`${ranking.category}:${ranking.kind}`} ranking={ranking}
          names={names} overview={overview} onDrilldown={onDrilldown} />)}
      </div> : <p role="status" className="glass-panel p-5 text-sm text-slate-400">Loading Gateway rankings…</p>}
  </>;
}
