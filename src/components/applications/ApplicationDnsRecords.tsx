'use client';

import { useEffect, useState } from 'react';
import { getApplicationDns } from '@/lib/api';
import type { ApplicationDnsRecord } from '@shared/types';

const ownership = {
  OWNED: { label: 'Managed by CloudGate', style: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' },
  SHARED: { label: 'Shared', style: 'border-blue-500/30 bg-blue-500/10 text-blue-300' },
  UNVERIFIED: { label: 'Ownership unverified', style: 'border-yellow-500/30 bg-yellow-500/10 text-yellow-300' },
};

export default function ApplicationDnsRecords({ applicationId, updatedAt }: { applicationId: string; updatedAt?: string }) {
  const [result, setResult] = useState<{ records: ApplicationDnsRecord[] } | { error: string }>();

  useEffect(() => {
    const abort = new AbortController();
    getApplicationDns(applicationId, abort.signal).then(({ data }) => {
      if (!data.success || data.result?.applicationId !== applicationId) throw new Error('DNS records could not be loaded');
      if (abort.signal.aborted) return;
      setResult(updatedAt && data.result.updatedAt !== updatedAt
        ? { error: 'The application changed. Refresh the page to see its current DNS records.' }
        : { records: data.result.records });
    }).catch(() => {
      if (!abort.signal.aborted) setResult({ error: 'DNS records could not be loaded. Refresh the page to try again.' });
    });
    return () => abort.abort();
  }, [applicationId, updatedAt]);

  return (
    <div className="mt-5 border-t border-white/10 pt-4">
      <h3 className="mb-2 text-sm font-semibold text-slate-200">DNS records</h3>
      <div aria-live="polite">
        {!result ? <p className="text-sm text-slate-400">Checking DNS ownership…</p> : 'error' in result ? (
          <p className="text-sm text-yellow-300">{result.error}</p>
        ) : result.records.length === 0 ? <p className="text-sm text-slate-400">No DNS records are linked.</p> : (
          <ul className="divide-y divide-white/10">
            {result.records.map(record => {
              const badge = ownership[record.ownership];
              return (
                <li key={record.hostname} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 py-3">
                  <div className="min-w-0">
                    <p className="break-all font-mono text-sm text-slate-200">{record.hostname}</p>
                    {record.target && <p className="mt-1 break-all font-mono text-xs text-slate-400">{record.target}</p>}
                    {record.reason && <p className="mt-1 text-xs text-slate-400">{record.reason}</p>}
                    {!!record.sharedWith?.length && <p className="mt-1 text-xs text-slate-400">Also used by {record.sharedWith.map(app => app.name).join(', ')}</p>}
                    {record.zoneName && <details className="mt-1 text-xs text-slate-400">
                      <summary className="cursor-pointer">{record.zoneName}</summary>
                      <dl className="mt-1 space-y-1 break-all">
                        <div><dt className="inline">Zone ID </dt><dd className="inline font-mono">{record.zoneId}</dd></div>
                        {record.recordId && <div><dt className="inline">Record ID </dt><dd className="inline font-mono">{record.recordId}</dd></div>}
                      </dl>
                    </details>}
                  </div>
                  <span className={`rounded-full border px-2.5 py-1 text-xs font-medium ${badge.style}`}>{badge.label}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
