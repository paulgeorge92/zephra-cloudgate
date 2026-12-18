'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getBackgroundAnalytics, getBackgroundAnalyticsObservations } from '@/lib/api';
import type { BackgroundAnalytics } from '@shared/types';

const dayMs = 86_400_000;
function localDate(ms: number) { return new Date(ms + 330 * 60_000).toISOString().slice(0, 10); }
function compact(value: bigint) { return new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(value); }

export default function DashboardActivitySummary() {
  const [data, setData] = useState<BackgroundAnalytics | null>(null);
  const [observations, setObservations] = useState<{ ruleId: string; title: string; detail: string }[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const today = localDate(Date.now());
    const endMs = Date.parse(today + 'T00:00:00Z') - dayMs;
    const start = new Date(endMs - 6 * dayMs).toISOString().slice(0, 10);
    const end = new Date(endMs).toISOString().slice(0, 10);
    getBackgroundAnalytics({ start, end }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setData(result.data.result ?? null); })
      .catch(() => { /* The Logs page provides status and retry controls. */ });
    getBackgroundAnalyticsObservations(controller.signal)
      .then(result => { if (!controller.signal.aborted) setObservations(result.data.result ?? []); })
      .catch(() => { /* Keep the activity summary independently available. */ });
    return () => controller.abort();
  }, []);
  const sessions = data?.totals.filter(row => row.dataset === 'sessions') ?? [];
  const dns = data?.totals.filter(row => row.dataset === 'dns') ?? [];
  const blocks = data?.totals.filter(row => row.dataset !== 'sessions').reduce((total, row) => total + BigInt(row.blocked), BigInt(0)) ?? BigInt(0);
  const measuredBytes = sessions.reduce((total, row) => total + BigInt(row.uploadBytes) + BigInt(row.downloadBytes), BigInt(0));
  return <section className="glass-panel mb-6 p-4 sm:p-5" aria-label="Gateway activity">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold text-white">Gateway activity · last 7 complete local days</h2>
      <Link href="/logs" className="text-xs text-orange-300 hover:underline">View logs and coverage →</Link>
    </div>
    {data?.publishedDays ? <>
      <div className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
        <p><span className="block text-xs text-slate-400">DNS events</span><strong className="text-white">{compact(dns.reduce((n, row) => n + BigInt(row.events), BigInt(0)))}</strong></p>
        <p><span className="block text-xs text-slate-400">Gateway block decisions</span><strong className="text-white">{compact(blocks)}</strong></p>
        <p><span className="block text-xs text-slate-400">Known session transfer</span><strong className="text-white">{(Number(measuredBytes) / 1_073_741_824).toFixed(2)} GiB</strong></p>
      </div>
      <p className="mt-2 text-xs text-slate-400">Gateway-observed traffic only · {data.publishedDays}/{data.requestedDays} dates published · {data.status === 'published' ? 'Complete coverage' : 'Partial analytics or source coverage'}</p>
      {observations.length ? <ul className="mt-3 space-y-2 border-t border-white/10 pt-3">
        {observations.slice(0, 2).map(item => <li key={item.ruleId} className="text-xs text-slate-300">
          <span className="font-semibold text-white">{item.title}:</span> {item.detail}
        </li>)}
      </ul> : null}
    </> : <p className="mt-3 text-xs text-slate-400">Analytics are being prepared. Open Logs to check coverage and job status.</p>}
  </section>;
}
