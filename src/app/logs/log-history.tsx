import { ChevronDown, Clock3 } from 'lucide-react';
import type { GatewayLogHistoryAttempt, GatewayLogHistoryRun, GatewayNotificationDeliveryStatus } from '@shared/types';
import { formatGatewayLogTime } from '@shared/gateway-log-time';
import { getGatewayLogHistory } from '@/lib/api';
import { LogPager, useLogPager } from './log-pagination';
import { LogError, logLabels } from './log-ui';

type Status = GatewayLogHistoryRun['status'] | GatewayLogHistoryAttempt['status'];
const statusStyle: Record<Status, { label: string; className: string }> = {
  running: { label: 'Running', className: 'bg-sky-400/10 text-sky-300' },
  success: { label: 'Successful', className: 'bg-emerald-400/10 text-emerald-300' },
  failed: { label: 'Failed', className: 'bg-rose-400/10 text-rose-300' },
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

function WindowDetails({ window }: { window: GatewayLogHistoryAttempt }) {
  return <li className="rounded-xl border border-white/8 bg-white/2 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="font-medium text-white">{window.category === 'sessions' ? 'Network sessions' : logLabels[window.category]} <span className="ml-2 text-xs font-normal text-slate-400">Attempt {window.attempts}</span></span>
      <HistoryBadge status={window.status} />
    </div>
    <p className="mt-1.5 text-xs leading-relaxed text-slate-400"><IstTime value={window.from} /> to <IstTime value={window.to} /></p>
    {window.finishedAt && <p className="mt-1 text-xs text-slate-400">Recorded <IstTime value={window.finishedAt} /></p>}
    {window.reason && <p className="mt-2 break-words text-xs leading-relaxed text-slate-200">{window.reason}</p>}
  </li>;
}

function RunDetails({ run }: { run: GatewayLogHistoryRun }) {
  const pending = run.windows.filter(window => window.status === 'pendingRetry').length;
  const skipped = run.windows.filter(window => window.status === 'skipped').length;
  const deliveries = run.deliveries ?? [];
  const deliveryIssue = deliveries.some(delivery => delivery.status === 'FAILED' || delivery.status === 'UNCERTAIN');
  return <li>
    <details className="group rounded-xl border border-white/8 bg-white/2">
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
        {run.windows.length > 0 ? <ul className="grid gap-2 lg:grid-cols-2">
          {run.windows.map(window => <WindowDetails key={`${window.category}:${window.from}`} window={window} />)}
        </ul> : <p className="text-xs text-slate-400">No category windows recorded for this run.</p>}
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
