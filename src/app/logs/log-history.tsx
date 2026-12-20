import { ChevronDown, Clock3 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { GatewayLogHistoryAttempt, GatewayLogHistoryRun, GatewayNotificationDeliveryStatus } from '@shared/types';
import { gatewayImportCategories, type GatewayImportCategory } from '@shared/types';
import { formatGatewayLogTime } from '@shared/gateway-log-time';
import { getGatewayLogHistory } from '@/lib/api';
import { LogPager, useLogPager } from './log-pagination';
import { LogError, logLabels } from './log-ui';

type Status = GatewayLogHistoryRun['status'] | GatewayLogHistoryAttempt['status'];
const statusStyle: Record<Status, { label: string; className: string }> = {
  queued: { label: 'Queued', className: 'bg-sky-400/10 text-sky-300' },
  running: { label: 'Running', className: 'bg-sky-400/10 text-sky-300' },
  cancelling: { label: 'Stopping', className: 'bg-amber-400/10 text-amber-300' },
  success: { label: 'Successful', className: 'bg-emerald-400/10 text-emerald-300' },
  failed: { label: 'Failed', className: 'bg-rose-400/10 text-rose-300' },
  cancelled: { label: 'Cancelled', className: 'bg-slate-400/10 text-slate-300' },
  partial: { label: 'Partially complete', className: 'bg-amber-400/10 text-amber-300' },
  gap: { label: 'Coverage gap', className: 'bg-amber-400/10 text-amber-300' },
  interrupted: { label: 'Interrupted', className: 'bg-orange-400/10 text-orange-300' },
  pendingRetry: { label: 'Pending retry', className: 'bg-amber-400/10 text-amber-300' },
  skipped: { label: 'Skipped', className: 'bg-rose-400/10 text-rose-300' },
};
const deliveriesText: Record<GatewayNotificationDeliveryStatus['status'], string> = {
  PENDING: 'Queued', SENDING: 'Sending', SENT: 'Accepted', FAILED: 'Failed', UNCERTAIN: 'Unconfirmed', CANCELLED: 'Cancelled',
};

function HistoryBadge({ status }: { status: Status }) {
  const style = statusStyle[status];
  return <span className={`inline-flex rounded-md px-2 py-1 text-xs font-medium ${style.className}`}>{style.label}</span>;
}

function IstTime({ value }: { value: string }) {
  return <time dateTime={value}>{formatGatewayLogTime(value, true)}</time>;
}

const countFormat = new Intl.NumberFormat('en-IN');
const formatCount = (value: number | bigint | string) => countFormat.format(BigInt(value));
const istDay = (value: string) => new Date(Date.parse(value) + 5.5 * 3_600_000).toISOString().slice(0, 10);
const categoryLabel = (category: GatewayImportCategory) => category === 'sessions' ? 'Network sessions' : logLabels[category];
const phaseLabel: Record<string, string> = {
  QUEUED: 'Waiting', COUNTING: 'Counting Cloudflare records', COUNTED: 'Counted',
  PARTIAL_COVERAGE: 'Counting available history', COUNT_RETRY: 'Count will retry',
  COUNT_UNAVAILABLE: 'Source count unavailable', UNAVAILABLE: 'Outside source history',
  FETCHING: 'Fetching records', VERIFYING: 'Verifying stored records',
  COMPLETE: 'Verified', COVERAGE_GAP: 'Coverage gap', RETRY_PENDING: 'Pending retry',
  INTERRUPTED: 'Interrupted',
  CANCELLED: 'Cancelled',
};

function categoryMetrics(windows: GatewayLogHistoryAttempt[], category: GatewayImportCategory, days: number) {
  const rows = windows.filter(window => window.category === category);
  const counted = rows.filter(window => window.sourceCountStart != null);
  const sum = (values: Array<number | bigint | string>) => values.reduce<bigint>((total, value) => total + BigInt(value), BigInt(0));
  return { category, days, countedDays: counted.length,
    expected: sum(counted.map(window => window.sourceCountStart!)),
    fetched: sum(rows.map(window => window.fetched ?? 0)),
    inserted: sum(rows.map(window => window.inserted ?? 0)),
    duplicates: sum(rows.map(window => window.duplicates ?? 0)),
    ignored: sum(rows.map(window => window.ignored ?? 0)),
    verified: rows.filter(window => window.status === 'success').length,
    stored: sum(rows.filter(window => window.status === 'success').map(window => window.storedCount ?? 0)),
    retry: rows.filter(window => window.status === 'pendingRetry').length,
    gaps: rows.filter(window => window.status === 'gap').length,
  };
}

function WindowDetails({ window }: { window: GatewayLogHistoryAttempt }) {
  return <li className="rounded-xl border border-white/8 bg-white/2 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="font-medium text-white">{categoryLabel(window.category)} <span className="ml-2 text-xs font-normal text-slate-400">Attempt {window.attempts}</span></span>
      <HistoryBadge status={window.status} />
    </div>
    <p className="mt-1.5 text-xs leading-relaxed text-slate-400"><IstTime value={window.from} /> to <IstTime value={window.to} /> · {window.phase ? phaseLabel[window.phase] ?? window.phase : 'Previous import'}</p>
    {window.cursorAt && Date.parse(window.cursorAt) > Date.parse(window.from) && <p className="mt-1 text-xs text-sky-200">Scanned through <IstTime value={window.cursorAt} /></p>}
    <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-300 sm:grid-cols-3">
      <span>Source at count: {window.sourceCountStart == null ? 'Unknown' : formatCount(window.sourceCountStart)}</span>
      <span>Fetched this run: {window.phase ? formatCount(window.fetched ?? 0) : 'Unavailable'}</span>
      <span>Newly saved: {window.phase ? formatCount(window.inserted ?? 0) : 'Unavailable'}</span>
      {window.phase && <><span>Already stored: {formatCount(window.duplicates ?? 0)}</span><span>Ignored: {formatCount(window.ignored ?? 0)}</span></>}
      {window.sourceCountEnd != null && <span>Source at verification: {formatCount(window.sourceCountEnd)}</span>}
      {window.storedCount != null && <span>Stored for day: {formatCount(window.storedCount)}</span>}
    </div>
    {window.lastActivityAt && <p className="mt-2 text-xs text-slate-400">Last activity <IstTime value={window.lastActivityAt} /></p>}
    {window.finishedAt && <p className="mt-1 text-xs text-slate-400">Recorded <IstTime value={window.finishedAt} /></p>}
    {window.reason && <p className="mt-2 break-words text-xs leading-relaxed text-slate-200">{window.reason}</p>}
  </li>;
}

function RunDetails({ run }: { run: GatewayLogHistoryRun }) {
  const pending = run.windows.filter(window => window.status === 'pendingRetry').length;
  const skipped = run.windows.filter(window => window.status === 'skipped').length;
  const deliveries = run.deliveries ?? [];
  const deliveryIssue = deliveries.some(delivery => delivery.status === 'FAILED' || delivery.status === 'UNCERTAIN');
  const grouped = new Map<string, GatewayLogHistoryAttempt[]>();
  for (const window of run.windows) {
    const day = istDay(window.from);
    grouped.set(day, [...(grouped.get(day) ?? []), window]);
  }
  const days = run.range
    ? Math.ceil((Date.parse(run.range.to) - Date.parse(run.range.from)) / 86_400_000)
    : grouped.size;
  const activeWindow = run.windows.find(window => window.status === 'running' || window.phase === 'COUNTING');
  const activeDay = activeWindow ? istDay(activeWindow.from) : null;
  const detailsRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (run.status === 'running' && detailsRef.current) detailsRef.current.open = true; }, [run.status]);
  const [openDay, setOpenDay] = useState<string | null>(activeDay);
  useEffect(() => { if (activeDay) setOpenDay(activeDay); }, [activeDay]);
  const metrics = gatewayImportCategories.map(category => categoryMetrics(run.windows, category, days));
  const verifiedDays = [...grouped.values()].filter(rows =>
    gatewayImportCategories.every(category => rows.some(row => row.category === category && row.status === 'success'))).length;
  const lastActivity = run.windows.map(window => window.lastActivityAt).filter((value): value is string => !!value)
    .sort().at(-1);
  const elapsedMinutes = Math.max(0, Math.round((Date.parse(run.finishedAt ?? new Date().toISOString()) - Date.parse(run.startedAt)) / 60_000));
  return <li>
    <details ref={detailsRef} className="group rounded-xl border border-white/8 bg-white/2">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 p-4 hover:bg-white/3">
        <Clock3 aria-hidden size={17} className="text-orange-400" />
        <div className="min-w-[11rem] flex-1">
          <p className="text-sm font-semibold text-white">{run.trigger === 'manual' ? 'Manual fetch' : run.trigger === 'scheduled' ? 'Scheduled import' : 'Gateway import'}</p>
          <p className="mt-1 text-xs text-slate-400">Started <IstTime value={run.startedAt} /></p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {pending > 0 && <span className="text-amber-300">{pending} pending {pending === 1 ? 'retry' : 'retries'}</span>}
          {skipped > 0 && <span className="text-rose-300">{skipped} skipped</span>}
          {deliveryIssue && <span className="text-amber-300">Delivery issue</span>}
          <HistoryBadge status={run.status} />
          <ChevronDown aria-hidden size={15} className="text-slate-400 group-open:rotate-180" />
        </div>
      </summary>
      <div className="space-y-3 border-t border-white/8 p-4">
        {run.finishedAt && <p className="text-xs text-slate-400">Finished <IstTime value={run.finishedAt} /></p>}
        {run.message && <p className="break-words text-sm leading-relaxed text-slate-300">{run.message}</p>}
        {run.range && <p className="text-sm text-white">Requested IST dates: {istDay(run.range.from)} through {istDay(new Date(Date.parse(run.range.to) - 1).toISOString())}</p>}
        <div className="grid gap-2 text-sm sm:grid-cols-3">
          <div className="rounded-lg bg-white/3 p-3"><span className="text-slate-400">Days verified</span><strong className="mt-1 block text-white">{verifiedDays} / {days}</strong></div>
          <div className="rounded-lg bg-white/3 p-3"><span className="text-slate-400">Elapsed</span><strong className="mt-1 block text-white">{elapsedMinutes} min</strong></div>
          <div className="rounded-lg bg-white/3 p-3"><span className="text-slate-400">Last activity</span><strong className="mt-1 block text-white">{lastActivity ? <IstTime value={lastActivity} /> : 'Waiting for first count'}</strong></div>
        </div>
        {run.status === 'running' && <div className="rounded-lg border border-sky-400/20 bg-sky-400/5 p-3 text-sm text-sky-100" role="status">
          {activeWindow ? <><strong>{phaseLabel[activeWindow.phase ?? ''] ?? 'Processing'}: {categoryLabel(activeWindow.category)} · {activeDay} IST</strong>
            {activeWindow.cursorAt && Date.parse(activeWindow.cursorAt) > Date.parse(activeWindow.from) && <span className="block text-xs text-sky-200">Scanned through <IstTime value={activeWindow.cursorAt} /></span>}</>
            : 'Preparing Cloudflare datasets or waiting for the next day to start.'}
        </div>}
        {run.windows.length > 0 && <div className="grid gap-3 lg:grid-cols-2">
          {metrics.map(metric => <div key={metric.category} className="rounded-lg border border-white/8 bg-white/2 p-3 text-xs text-slate-300">
            <div className="flex justify-between gap-2"><strong className="text-sm text-white">{categoryLabel(metric.category)}</strong><span>{metric.verified}/{metric.days} days verified</span></div>
            <progress className="mt-2 h-1.5 w-full accent-orange-400" value={metric.verified} max={Math.max(1, metric.days)} aria-label={`${categoryLabel(metric.category)} verified days`} />
            <p className="mt-2">{metric.countedDays === metric.days ? 'Source at initial count' : 'Known source count'}: <strong className="text-white">{metric.countedDays ? formatCount(metric.expected) : 'Unknown'}</strong> · {metric.countedDays}/{metric.days} days counted</p>
            <p className="mt-1">Fetched: {formatCount(metric.fetched)} · Newly saved: {formatCount(metric.inserted)} · Already stored: {formatCount(metric.duplicates)}</p>
            <p className="mt-1">Verified stored: {formatCount(metric.stored)} · Ignored: {formatCount(metric.ignored)}</p>
            {(metric.retry > 0 || metric.gaps > 0) && <p className="mt-1 text-amber-200">{metric.retry} need retry · {metric.gaps} coverage gaps</p>}
          </div>)}
        </div>}
        {deliveries.length > 0 && <div>
          <h3 className="mb-2 text-xs font-semibold text-white">Notification delivery</h3>
          <ul className="grid gap-2 sm:grid-cols-2">
            {deliveries.map(delivery => <li key={delivery.channel} className="rounded-lg border border-white/8 p-3 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-white">{delivery.channel === 'email' ? 'Email' : 'Telegram'}</span>
                <span className={delivery.failure ? 'text-amber-200' : 'text-slate-300'}>{deliveriesText[delivery.status]}</span>
              </div>
              {delivery.failure && <p className="mt-1 break-words text-slate-400">{delivery.failure}</p>}
            </li>)}
          </ul>
        </div>}
        {run.windows.length > 0 ? <section aria-label="Import progress by IST day" className="space-y-2">
          {[...grouped.entries()].map(([day, windows]) => <div key={day} className="rounded-lg border border-white/8">
            <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left text-sm text-white"
              aria-expanded={openDay === day} onClick={() => setOpenDay(current => current === day ? null : day)}>
              <span>{day} IST {day === activeDay && <span className="ml-2 text-sky-300">Now processing</span>}</span>
              <span className="flex flex-wrap items-center gap-2">{gatewayImportCategories.map(category => {
                const window = windows.find(row => row.category === category);
                return window ? <span key={category} className="text-xs text-slate-400">{categoryLabel(category)}: {statusStyle[window.status].label}</span> : null;
              })}<ChevronDown aria-hidden size={14} className={openDay === day ? 'rotate-180 text-orange-300' : 'text-slate-400'} /></span>
            </button>
            {openDay === day && <ul className="grid gap-2 border-t border-white/8 p-2 lg:grid-cols-2">
              {windows.map(window => <WindowDetails key={`${window.category}:${window.from}`} window={window} />)}
            </ul>}
          </div>)}
        </section> : <p className="text-xs text-slate-400">No category windows recorded for this run.</p>}
      </div>
    </details>
  </li>;
}

export default function LogHistory() {
  const paging = useLogPager(getGatewayLogHistory, 5000);
  const { page } = paging;
  return <section aria-labelledby="gateway-history" className="glass-panel overflow-hidden">
    <header className="px-4 pt-4 sm:px-5">
      <h2 id="gateway-history" className="text-lg font-semibold text-white">Gateway import history</h2>
      <p className="mt-1 text-sm text-slate-400">Manual and scheduled runs for this Cloudflare account.</p>
    </header>
    <div className="p-4 sm:px-5">
      {page === 'error' ? <LogError message="CloudGate could not load the import history." retry={paging.retry} /> :
        !page ? <p role="status" className="text-sm text-slate-400">Loading import history…</p> :
          page.runs.length === 0 ? <p className="text-sm text-slate-400">No import runs recorded for this account.</p> :
            <ol className="space-y-2">{page.runs.map(run => <RunDetails key={run.id} run={run} />)}</ol>}
    </div>
    <LogPager label="Import history pages" previous={paging.hasPrevious ? paging.previous : undefined}
      next={page && page !== 'error' && page.nextCursor ? () => paging.next(page.nextCursor!) : undefined} />
  </section>;
}
