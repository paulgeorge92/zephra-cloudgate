'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { isAxiosError } from 'axios';
import { Waypoints } from 'lucide-react';
import { getTunnel } from '@/lib/api';
import TunnelHealthBadge, { type TunnelHealthDisplay } from '@/components/tunnels/TunnelHealthBadge';

type TunnelLookup = { name?: string; health: TunnelHealthDisplay };

export default function ApplicationTunnelHealth({ tunnelIds }: { tunnelIds: string[] }) {
  const [results, setResults] = useState<Partial<Record<string, TunnelLookup>>>({});

  useEffect(() => {
    const abort = new AbortController();

    function update(id: string, result: TunnelLookup) {
      if (!abort.signal.aborted) setResults(previous => ({ ...previous, [id]: result }));
    }

    for (const id of tunnelIds) {
      getTunnel(id, abort.signal).then(({ data }) => {
        if (!data.success || data.result?.cfTunnelId?.toLowerCase() !== id.toLowerCase()) {
          update(id, { health: 'UNAVAILABLE' });
          return;
        }
        update(id, { name: data.result.name, health: data.result.health ?? 'UNAVAILABLE' });
      }).catch((error: unknown) => {
        update(id, { health: isAxiosError(error) && error.response?.status === 404 ? 'NOT_FOUND' : 'UNAVAILABLE' });
      });
    }

    return () => abort.abort();
  }, [tunnelIds]);

  return (
    <section className="xl:col-span-2 glass-panel p-6">
      <div className="mb-4 flex items-center gap-2">
        <Waypoints className="size-5 text-[#f38020]" />
        <h2 className="text-lg font-semibold text-white">Tunnel health</h2>
      </div>
      {tunnelIds.length ? (
        <ul className="space-y-2">
          {tunnelIds.map(id => {
            const result = results[id];
            return (
              <li key={id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/[0.02] p-4">
                <div className="min-w-0">
                  {result?.name ? (
                    <Link href={`/tunnels/${encodeURIComponent(id)}`} className="break-words text-sm font-semibold text-white hover:text-[#f38020]">
                      {result.name}
                    </Link>
                  ) : (
                    <p className="text-sm font-semibold text-white">Linked tunnel</p>
                  )}
                  <p className="mt-1 break-all font-mono text-xs text-slate-500">{id}</p>
                </div>
                <TunnelHealthBadge health={result?.health ?? 'CHECKING'} />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-slate-500">No tunnel is linked to this application.</p>
      )}
    </section>
  );
}
