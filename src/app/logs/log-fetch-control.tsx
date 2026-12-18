'use client';

import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getGatewayLogRun, startGatewayLogRun } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';
import type { GatewayLogRun } from '@shared/types';

export default function LogFetchControl({ onFinished }: { onFinished: () => void }) {
  const [run, setRun] = useState<GatewayLogRun | null>(null);
  const [starting, setStarting] = useState(false);
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [revision, setRevision] = useState(0);
  const followed = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const { data } = await getGatewayLogRun(controller.signal);
        if (controller.signal.aborted) return;
        requireActionSuccess(data, 'Could not check the import status.');
        const current = data.result ?? null;
        setStatusUnavailable(false);
        setRun(current);
        if (current?.status === 'running') {
          followed.current = current.id;
          timer = setTimeout(check, 2500);
        } else if (followed.current) {
          if (current?.id === followed.current) {
            if (current.status === 'success') toast.success(current.message);
            else toast.error(current.message);
          } else {
            toast.error('CloudGate could not verify the outcome of the previous import.');
          }
          followed.current = null;
          onFinished();
        }
      } catch {
        if (controller.signal.aborted) return;
        setStatusUnavailable(true);
        if (followed.current) timer = setTimeout(check, 5000);
      }
    }
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [onFinished, revision]);

  async function fetchNow() {
    setStarting(true);
    try {
      const { data } = await startGatewayLogRun();
      requireActionSuccess(data, 'Could not start the Gateway log import.');
      if (!data.result?.run) throw new Error('Gateway import is unavailable. Try again shortly.');
      const current = data.result.run;
      followed.current = current.id;
      setRun(current);
      setRevision(value => value + 1);
    } catch (error) {
      toast.failure(error, 'CloudGate could not start the Gateway log import.');
      setRevision(value => value + 1);
    } finally {
      setStarting(false);
    }
  }

  const running = run?.status === 'running';
  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      <button type="button" className="btn-orange inline-flex items-center gap-2 px-4 py-2 text-sm disabled:opacity-50"
        disabled={starting || running} onClick={fetchNow}>
        <RefreshCw aria-hidden size={15} className={starting || running ? 'animate-spin' : undefined} />
        {starting ? 'Starting import…' : running ? 'Fetching logs…' : 'Fetch now'}
      </button>
      {running && <p role="status" className="text-xs text-slate-400">
        {statusUnavailable ? 'Checking import status again shortly.' :
          `${run.trigger === 'manual' ? 'Manual' : 'Scheduled'} import in progress. Fetch now will be available when it finishes.`}
      </p>}
    </div>
  );
}
