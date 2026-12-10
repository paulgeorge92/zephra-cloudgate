'use client';

import { useEffect, useState } from 'react';
import type { GatewayLogRangeDays, GatewaySessionUsage } from '@shared/types';
import { getGatewaySessionUsage } from '@/lib/api';
import { LogError, logCounts } from './log-ui';

function formatBytes(value: string | null) {
  if (value === null) return 'Unavailable';
  const bytes = BigInt(value);
  const gib = BigInt(1024 ** 3);
  const mib = BigInt(1024 ** 2);
  if (bytes < mib) return logCounts.format(bytes) + ' B';
  const [unit, label] = bytes >= gib ? [gib, 'GiB'] : [mib, 'MiB'];
  const ten = BigInt(10);
  const tenths = (ten * bytes + unit / BigInt(2)) / unit;
  return logCounts.format(tenths / ten) + '.' + (tenths % ten) + ' ' + label;
}

export default function LogSessionUsage({ days, until }: { days: GatewayLogRangeDays; until: number }) {
  const [result, setResult] = useState<GatewaySessionUsage | 'error'>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void getGatewaySessionUsage(days, until, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setResult(data.result ?? 'error');
    }).catch(() => {
      if (!controller.signal.aborted) setResult('error');
    });
    return () => controller.abort();
  }, [days, until, retry]);
  return <section className="glass-panel space-y-3 p-4 sm:p-5" aria-labelledby="log-session-usage">
    <h2 id="log-session-usage" className="text-sm font-semibold text-white">Completed network sessions</h2>
    {result === 'error' ? <LogError message="CloudGate could not load network session usage." retry={() => {
      setResult(undefined);
      setRetry(value => value + 1);
    }} /> : !result ? <p role="status" className="text-sm text-slate-400">Loading session usage…</p> : <>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ['Sessions', result.completedSessions === null ? 'Unavailable' : logCounts.format(result.completedSessions)],
          ['Upload', formatBytes(result.uploadBytes)],
          ['Download', formatBytes(result.downloadBytes)],
          ['Total', formatBytes(result.totalBytes)],
        ].map(([label, value]) => <div key={label} className="rounded-xl border border-white/10 bg-white/3 p-3">
          <dt className="text-xs text-slate-400">{label}</dt>
          <dd className="mt-1 text-sm font-semibold text-white">{value}</dd>
        </div>)}
      </dl>
      <p className="text-xs text-slate-400">
        {result.coverage === 'unknown' ? 'Session coverage is unavailable for these dates.' :
          result.coverage === 'partial' ? 'Session coverage is partial for these dates.' :
            'Totals cover sessions that ended in the selected dates.'}
        {' '}Gateway action and policy filters apply to the traffic charts.
      </p>
    </>}
  </section>;
}
