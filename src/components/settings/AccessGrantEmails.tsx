'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { requireActionSuccess, toast } from '@/lib/toast';
import { getAccessGrantEmails, retryAccessGrantEmail } from '@/lib/api';
import type { AccessGrantEmailHistory, AccessGrantEmailStatus } from '@shared/types';

const labels: Record<AccessGrantEmailStatus['status'], string> = {
  PENDING: 'Queued', SENDING: 'Sending', SENT: 'Accepted by SMTP', FAILED: 'Failed', UNCERTAIN: 'Unconfirmed', CANCELLED: 'Cancelled',
};

export default function AccessGrantEmails() {
  const [history, setHistory] = useState<AccessGrantEmailHistory | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState<string>();
  const [error, setError] = useState('');
  const latestRequest = useRef(0);
  const emails = history?.emails;

  const refresh = useCallback(async () => {
    const request = ++latestRequest.current;
    try {
      const { data } = await getAccessGrantEmails(page);
      if (request === latestRequest.current) {
        setHistory(data.result ?? { emails: [], hasMore: false });
        setError('');
      }
    } catch {
      if (request === latestRequest.current) setError('CloudGate could not load Access grant emails.');
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [page]);

  useEffect(() => { void refresh(); }, [refresh]);
  const processing = emails?.some(email => email.status === 'PENDING' || email.status === 'SENDING');
  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [processing, refresh]);

  async function retry(email: AccessGrantEmailStatus) {
    setRetrying(email.id);
    setError('');
    try {
      const { data } = await retryAccessGrantEmail(email.id, email.status === 'UNCERTAIN');
      requireActionSuccess(data, 'CloudGate could not retry this email.');
      toast.success('Email queued for retry.');
      await refresh();
    } catch (error) {
      toast.failure(error, 'CloudGate could not retry this email.');
    } finally {
      setRetrying(undefined);
    }
  }

  function changePage(target: number) {
    latestRequest.current++;
    setHistory(null);
    setLoading(true);
    setPage(target);
  }

  return (
    <div className="mt-8 border-t border-white/10 pt-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="font-semibold text-white">Access grant emails</h3>
        <button type="button" className="btn-secondary text-sm" disabled={loading || !!retrying} onClick={() => void refresh()}>
          Refresh
        </button>
      </div>
      {loading && <p role="status" className="text-sm text-slate-400">Loading delivery history…</p>}
      {error && <p role="alert" className="mb-3 text-sm text-red-300">{error}</p>}
      {emails?.length === 0 && <p className="text-sm text-slate-400">No Access grant emails yet.</p>}
      {!!emails?.length && <ul className="divide-y divide-white/10">
        {emails.map(email => <li key={email.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0">
            <p className="break-words text-sm font-medium text-white">{email.applicationName}</p>
            <p className="break-all text-sm text-slate-400">{email.recipient}</p>
            {email.failure && <p className="mt-1 break-words text-sm text-amber-300">{email.failure}</p>}
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-300">{labels[email.status]}</span>
            {(email.status === 'FAILED' || email.status === 'UNCERTAIN') && (
              <button type="button" className="btn-secondary text-sm" disabled={!!retrying} onClick={() => void retry(email)}>
                {retrying === email.id ? 'Queuing…' : email.status === 'UNCERTAIN' ? 'Retry anyway' : 'Retry'}
              </button>
            )}
          </div>
        </li>)}
      </ul>}
      {(page > 1 || history?.hasMore) && (
        <div className="mt-4 flex items-center gap-3">
          <button type="button" className="btn-secondary text-sm" disabled={loading || !!retrying || page === 1} onClick={() => changePage(page - 1)}>Previous</button>
          <span className="text-sm text-slate-400">Page {page}</span>
          <button type="button" className="btn-secondary text-sm" disabled={loading || !!retrying || !history?.hasMore} onClick={() => changePage(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
}
