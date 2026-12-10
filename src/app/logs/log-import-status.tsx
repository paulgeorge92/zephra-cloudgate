'use client';

import { Clock3, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { GatewayLogCategory, GatewayLogImportStatus } from '@shared/types';
import { getGatewayLogImportStatus } from '@/lib/api';
import { formatGatewayLogTime } from '@shared/gateway-log-time';

const categoryLabels = { dns: 'DNS', network: 'Network', http: 'HTTP', sessions: 'Network sessions' };

export function useLogImportStatus(importRevision: number) {
  const [status, setStatus] = useState<GatewayLogImportStatus[] | 'error'>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void getGatewayLogImportStatus(controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setStatus(data.success && Array.isArray(data.result) ? data.result : 'error');
    }).catch(() => {
      if (!controller.signal.aborted) setStatus('error');
    });
    return () => controller.abort();
  }, [importRevision, revision]);

  function refresh() {
    setStatus(undefined);
    setRevision(value => value + 1);
  }

  return { status, refresh };
}

type ImportStatus = ReturnType<typeof useLogImportStatus>;

export function LogWindowEnd({ category, status, refresh }: ImportStatus & { category: GatewayLogCategory }) {
  const windowEnd = Array.isArray(status) ? status.find(entry => entry.category === category)?.windowEnd : null;
  return <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
    <Clock3 aria-hidden className="size-4 shrink-0 text-orange-400" />
    <span>Last refresh</span>
    {windowEnd ? <time className="text-slate-200" dateTime={windowEnd}>{formatGatewayLogTime(windowEnd, true)}</time>
      : status === 'error' ? <button type="button" className="text-amber-300 underline underline-offset-4" onClick={refresh}>Unavailable · Retry</button>
        : <span>{status ? 'No successful fetch recorded' : 'Checking…'}</span>}
  </div>;
}

export default function LogImportStatus({ status, refresh }: ImportStatus) {
  return (
    <section aria-labelledby="log-import-status" className="glass-panel mb-6 p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 id="log-import-status" className="flex items-center gap-2 text-sm font-semibold text-white">
          <Clock3 aria-hidden className="h-4 w-4 text-orange-400" /> Last successful Gateway log fetch
        </h2>
        <button type="button" onClick={refresh} disabled={status === undefined} className="btn-ghost inline-flex items-center gap-2 px-3 py-1.5 text-xs">
          <RefreshCw aria-hidden className="h-3.5 w-3.5" /> Refresh status
        </button>
      </div>
      {status === 'error' ? <p role="alert" className="text-sm text-amber-200">CloudGate could not load the import status.</p> :
        !status ? <p role="status" className="text-sm text-slate-400">Loading import status…</p> :
          <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {status.map(({ category, lastSuccessfulFetchAt, windowEnd, sourceChangedAt }) => (
              <div key={category} className="rounded-xl border border-white/10 bg-white/3 p-3">
                <dt className="text-xs font-semibold text-slate-400">{categoryLabels[category]}</dt>
                <dd className="mt-1 text-sm font-medium text-white">
                  {lastSuccessfulFetchAt ? <time dateTime={lastSuccessfulFetchAt}>{formatGatewayLogTime(lastSuccessfulFetchAt)}</time> :
                    'No successful fetch recorded'}
                </dd>
                {windowEnd && <dd className="mt-1 text-xs text-slate-400">
                  Window ended <time dateTime={windowEnd}>{formatGatewayLogTime(windowEnd)}</time>
                </dd>}
                {sourceChangedAt && <dd className="mt-1 text-xs text-slate-400">
                  Log Explorer cutover <time dateTime={sourceChangedAt}>{formatGatewayLogTime(sourceChangedAt)}</time>
                </dd>}
              </div>
            ))}
          </dl>}
    </section>
  );
}
