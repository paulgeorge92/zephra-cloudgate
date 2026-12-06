import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { RequestResponse } from '@shared/types';

export function useLogPager<T>(
  load: (cursor: string | undefined, signal: AbortSignal) => Promise<{ data: RequestResponse<T> }>, pollMs = 0,
) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<T | 'error'>();
  const [revision, setRevision] = useState(0);
  const cursor = cursors.at(-1);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const { data } = await load(cursor, controller.signal);
        if (!controller.signal.aborted) setPage(data.success && data.result ? data.result : 'error');
      } catch {
        if (!controller.signal.aborted) setPage('error');
      } finally {
        if (!controller.signal.aborted && pollMs && !cursor) timer = setTimeout(refresh, pollMs);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [load, cursor, revision, pollMs]);

  return {
    page, hasPrevious: cursors.length > 0,
    previous: () => { setPage(undefined); setCursors(stack => stack.slice(0, -1)); },
    next: (token: string) => { setPage(undefined); setCursors(stack => [...stack, token]); },
    retry: () => { setPage(undefined); setRevision(value => value + 1); },
  };
}

export function LogPager({ label, previous, next }: { label: string; previous?: () => void; next?: () => void }) {
  if (!previous && !next) return null;
  return <nav aria-label={label} className="flex flex-wrap items-center justify-end gap-2 border-t border-white/5 px-4 py-3">
    <button type="button" disabled={!previous} onClick={previous} className="btn-ghost inline-flex items-center gap-1 px-2.5 py-1.5 text-xs disabled:opacity-40">
      <ChevronLeft aria-hidden size={14} /> Previous
    </button>
    <button type="button" disabled={!next} onClick={next} className="btn-ghost inline-flex items-center gap-1 px-2.5 py-1.5 text-xs disabled:opacity-40">
      Next <ChevronRight aria-hidden size={14} />
    </button>
  </nav>;
}
