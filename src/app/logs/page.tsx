'use client';

import { Tabs } from '@base-ui/react/tabs';
import { ChevronLeft, ChevronRight, Globe2, Network, ShieldBan } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import AppLayout from '@/components/layout/AppLayout';
import { getGatewayLogEvents, getGatewayLogInsights } from '@/lib/api';
import { formatGatewayLogTime } from '@shared/gateway-log-time';
import { gatewayLogCategories, type GatewayLogCategory, type GatewayLogEvent, type RequestResponse } from '@shared/types';
import LogImportStatus from './log-import-status';
import LogFetchControl from './log-fetch-control';

const categoryLabels = { dns: 'DNS', network: 'Network', http: 'HTTP' };
const columns = {
  dns: ['DNS name', 'Query type', 'Protocol'],
  network: ['Hostname', 'Destination IP', 'Port', 'Protocol'],
  http: ['Hostname', 'Method', 'HTTP status'],
};
const formatCount = new Intl.NumberFormat('en-IN');

function useLogPage<T>(load: (cursor: string | undefined, signal: AbortSignal) => Promise<{ data: RequestResponse<T> }>) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [result, setResult] = useState<T | 'error'>();
  const [revision, setRevision] = useState(0);
  const cursor = cursors.at(-1);

  useEffect(() => {
    const controller = new AbortController();
    void load(cursor, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setResult(data.success && data.result ? data.result : 'error');
    }).catch(() => {
      if (!controller.signal.aborted) setResult('error');
    });
    return () => controller.abort();
  }, [load, cursor, revision]);

  return {
    result,
    page: cursors.length + 1,
    previous: () => {
      setResult(undefined);
      setCursors(stack => stack.slice(0, -1));
    },
    next: (token: string) => {
      setResult(undefined);
      setCursors(stack => [...stack, token]);
    },
    retry: () => {
      setResult(undefined);
      setRevision(value => value + 1);
    },
  };
}

function PageControls({ label, page, hasNext, onPrevious, onNext }: {
  label: string; page: number; hasNext: boolean; onPrevious: () => void; onNext: () => void;
}) {
  if (page === 1 && !hasNext) return null;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-end gap-2 px-4 py-3 text-xs sm:px-5">
      <button type="button" className="btn-ghost inline-flex items-center gap-1 px-2.5 py-1.5 disabled:opacity-40" disabled={page === 1} onClick={onPrevious}>
        <ChevronLeft aria-hidden size={14} /> Previous
      </button>
      <button type="button" className="btn-ghost inline-flex items-center gap-1 px-2.5 py-1.5 disabled:opacity-40" disabled={!hasNext} onClick={onNext}>
        Next <ChevronRight aria-hidden size={14} />
      </button>
    </nav>
  );
}

function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 text-sm text-amber-200" role="alert">
    <p>{message}</p>
    <button type="button" onClick={retry} className="mt-2 font-semibold underline underline-offset-4">Try again</button>
  </div>;
}

function EventTime({ timestamp }: { timestamp: string }) {
  return <time dateTime={timestamp}>{formatGatewayLogTime(timestamp, true)}</time>;
}

function InsightPeriod({ from, to }: { from: string; to: string }) {
  return <p className="mt-1 text-xs leading-relaxed text-slate-400">
    <time dateTime={from}>{formatGatewayLogTime(from)}</time>
    {' to '}
    <time dateTime={to}>{formatGatewayLogTime(to)}</time>
  </p>;
}

function TrafficOverview() {
  const { result, page, previous, next, retry } = useLogPage(getGatewayLogInsights);
  return (
    <section aria-labelledby="gateway-overview" className="mb-6">
      <h2 id="gateway-overview" className="text-lg font-semibold text-white">Traffic overview</h2>
      <p className="mb-4 mt-1 text-sm text-slate-400">The 24 hours ending at each category’s latest successful import window.</p>
      {result === 'error' ? <LoadError message="CloudGate could not load the traffic overview." retry={retry} /> :
        !result ? <p role="status" className="glass-panel p-5 text-sm text-slate-400">Loading traffic overview…</p> : (
          <div className="grid gap-4 xl:grid-cols-2">
            <article className="glass-panel min-w-0 p-4 sm:p-5">
              <header className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="flex items-center gap-2 text-sm font-semibold text-white"><Globe2 aria-hidden size={16} className="text-orange-400" /> Top DNS names</h3>
                  {result.dns && <InsightPeriod from={result.dns.from} to={result.dns.to} />}
                </div>
                {result.dns && <div className="flex items-center gap-2 rounded-lg border border-orange-400/20 bg-orange-400/10 px-3 py-2 text-xs text-orange-200">
                  <ShieldBan aria-hidden size={14} /> <span><strong className="tabular-nums">{formatCount.format(result.dns.blockedQueries)}</strong> blocked queries</span>
                </div>}
              </header>
              {!result.dns ? <p className="mt-4 text-sm text-slate-400">Waiting for a successful DNS import in the retention period.</p> :
                !result.dns.topNames.length ? <p className="mt-4 text-sm text-slate-400">No DNS names in this window.</p> : (
                  <ul className="mt-4 space-y-3">
                    {result.dns.topNames.map(({ name, queries }) => (
                      <li key={name}>
                        <div className="mb-1 flex items-baseline justify-between gap-3 text-xs">
                          <span className="break-all text-slate-200">{name}</span>
                          <span className="shrink-0 tabular-nums text-slate-400">{formatCount.format(queries)} {queries === 1 ? 'query' : 'queries'}</span>
                        </div>
                        <div aria-hidden className="h-1 rounded-full bg-white/8">
                          <div className="h-full rounded-full bg-orange-400/70" style={{ width: `${queries / (result.dns?.topNames[0]?.queries || 1) * 100}%` }} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
            </article>
            <article className="glass-panel min-w-0 p-4 sm:p-5">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-white"><Network aria-hidden size={16} className="text-orange-400" /> Unique HTTP hosts per user</h3>
              {result.http ? <>
                <InsightPeriod from={result.http.from} to={result.http.to} />
                <p className="mt-2 text-xs text-slate-400">Allowed HTTP requests with a user email.</p>
                {result.http.users.length ? (
                  <table className="mt-3 w-full text-left text-xs">
                    <thead className="border-b border-white/10 text-slate-400">
                      <tr><th scope="col" className="py-2 font-medium">User</th><th scope="col" className="whitespace-nowrap py-2 pl-3 text-right font-medium">Unique hosts</th></tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {result.http.users.map(user => <tr key={user.email}>
                        <td className="break-all py-2 text-slate-200">{user.email}</td>
                        <td className="py-2 pl-3 text-right tabular-nums text-slate-300">{formatCount.format(user.uniqueHosts)}</td>
                      </tr>)}
                    </tbody>
                  </table>
                ) : <p className="mt-4 text-sm text-slate-400">No allowed HTTP requests with a user email in this window.</p>}
                <PageControls label="HTTP insight pages" page={page} hasNext={!!result.http.nextCursor}
                  onPrevious={previous} onNext={() => { if (result.http?.nextCursor) next(result.http.nextCursor); }} />
              </> : <p className="mt-4 text-sm text-slate-400">Waiting for a successful HTTP import in the retention period.</p>}
            </article>
          </div>
        )}
    </section>
  );
}

function eventDetails(event: GatewayLogEvent) {
  if (event.category === 'dns') return [event.name, event.queryType, event.protocol];
  if (event.category === 'network') return [event.hostname, event.destinationIp, event.destinationPort || null, event.protocol];
  return [event.hostname, event.method, event.status];
}

function GatewayEvents({ category }: { category: GatewayLogCategory }) {
  const load = useCallback((cursor: string | undefined, signal: AbortSignal) => getGatewayLogEvents(category, cursor, signal), [category]);
  const { result, page, previous, next, retry } = useLogPage(load);
  const heading = categoryLabels[category];
  if (result === 'error') return <LoadError message={`CloudGate could not load ${heading} events.`} retry={retry} />;
  if (!result) return <p role="status" className="p-5 text-sm text-slate-400">Loading {heading} events…</p>;
  return (
    <>
      {result.events.length ? (
        <div className="overflow-x-auto" role="region" aria-label={`${heading} event table`} tabIndex={0}>
          <table className="w-full text-left text-xs">
            <thead className="border-y border-white/8 bg-white/3 text-slate-400">
              <tr>
                {['Time (IST)', 'User', ...columns[category], 'Decision'].map(label =>
                  <th scope="col" key={label} className="whitespace-nowrap px-4 py-3 font-semibold">{label}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {result.events.map(event => (
                <tr key={event.id} className="text-slate-300 hover:bg-white/3">
                  <td className="whitespace-nowrap px-4 py-3"><EventTime timestamp={event.observedAt} /></td>
                  <td className="px-4 py-3">{event.email ?? '—'}</td>
                  {eventDetails(event).map((value, index) =>
                    <td key={columns[category][index]} className="break-words px-4 py-3">{value ?? '—'}</td>)}
                  <td className="px-4 py-3">
                    {event.decision ? <span className={/block/i.test(event.decision) ? 'text-rose-300' : 'text-slate-200'}>{event.decision}</span> : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="px-5 py-6 text-sm text-slate-400">No imported {heading} events on this page.</p>}
      <PageControls label={`${heading} event pages`} page={page} hasNext={!!result.nextCursor}
        onPrevious={previous} onNext={() => { if (result.nextCursor) next(result.nextCursor); }} />
    </>
  );
}

export default function LogsPage() {
  const [revision, setRevision] = useState(0);
  const refreshLogs = useCallback(() => setRevision(value => value + 1), []);
  return (
    <AppLayout compactNavigation>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mb-2 text-3xl font-bold text-white">Logs</h1>
          <p className="text-sm text-slate-400">Cloudflare Gateway traffic retained for 365 days.</p>
        </div>
        <LogFetchControl onFinished={refreshLogs} />
      </header>
      <TrafficOverview key={revision} />
      <LogImportStatus key={revision} />
      <section aria-labelledby="gateway-events" className="glass-panel min-w-0 overflow-hidden">
        <h2 id="gateway-events" className="px-4 pt-4 text-lg font-semibold text-white sm:px-5">Gateway activity</h2>
        <Tabs.Root defaultValue="dns">
          <Tabs.List aria-label="Gateway activity categories" className="m-4 flex w-fit gap-1 rounded-xl border border-white/8 bg-white/3 p-1 sm:mx-5">
            {gatewayLogCategories.map(category =>
              <Tabs.Tab key={category} value={category}
                className="rounded-lg px-3 py-2 text-xs font-semibold text-slate-400 hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-orange-400 data-active:bg-orange-400/15 data-active:text-orange-300">
                {categoryLabels[category]}
              </Tabs.Tab>)}
          </Tabs.List>
          {gatewayLogCategories.map(category => <Tabs.Panel key={category} value={category}><GatewayEvents key={revision} category={category} /></Tabs.Panel>)}
        </Tabs.Root>
      </section>
    </AppLayout>
  );
}
