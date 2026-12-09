'use client';

import { Tabs } from '@base-ui/react/tabs';
import { CalendarDays } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import AppLayout from '@/components/layout/AppLayout';
import { getGatewayLogLabels } from '@/lib/api';
import { gatewayLogCategories, gatewayLogRangeDays, type GatewayLogFilters, type GatewayLogLabels, type GatewayLogRangeDays, type GatewayLogView } from '@shared/types';
import LogFetchControl from './log-fetch-control';
import LogImportStatus from './log-import-status';
import LogAnalytics from './log-analytics';
import LogActivity from './log-activity';
import LogFilters, { noLogFilters } from './log-filters';
import LogHistory from './log-history';
import { logLabels, type LogNames } from './log-ui';

const views = ['overview', ...gatewayLogCategories, 'history'] as const;
type LogView = typeof views[number];

function LogTrafficPanel({ view, days, until, filters, names, dataKey, trafficKey, onSelect }: {
  view: GatewayLogView; days: GatewayLogRangeDays; until: number; filters: GatewayLogFilters; names: LogNames;
  dataKey: string; trafficKey: string; onSelect: (view: LogView) => void;
}) {
  const [readyKey, setReadyKey] = useState<string>();
  const onReady = useCallback(() => setReadyKey(trafficKey), [trafficKey]);

  return <>
    <LogAnalytics key={trafficKey} view={view} days={days} until={until} filters={filters} names={names} onSelect={onSelect} activityReady={readyKey === trafficKey} />
    {view === 'overview' ? <LogImportStatus key={dataKey} /> :
      <LogActivity category={view} days={days} until={until} filters={filters} names={names} dataKey={trafficKey} onReady={onReady} />}
  </>;
}

function LogsContent() {
  const [view, setView] = useState<LogView>('overview');
  const [days, setDays] = useState<GatewayLogRangeDays>(30);
  const [until, setUntil] = useState(() => Date.now());
  const [revision, setRevision] = useState(0);
  const [filters, setFilters] = useState<GatewayLogFilters>(noLogFilters);
  const [filterRevision, setFilterRevision] = useState(0);
  const [labels, setLabels] = useState<GatewayLogLabels>({ devices: [], policies: [] });
  const names = useMemo<LogNames>(() => ({
    devices: new Map(labels.devices.map(({ id, name }) => [id, name])),
    policies: new Map(labels.policies.map(({ id, name }) => [id, name])),
  }), [labels]);

  useEffect(() => {
    const controller = new AbortController();
    void getGatewayLogLabels(controller.signal).then(({ data }) => {
      if (!controller.signal.aborted && data.result) setLabels(data.result);
    }).catch(() => {
      // Local logs remain available with stored IDs if Cloudflare cannot resolve their names.
    });
    return () => controller.abort();
  }, [revision]);

  const refreshLogs = useCallback(() => {
    setUntil(Date.now());
    setRevision(value => value + 1);
  }, []);
  const dataKey = `${days}-${until}-${revision}`;
  const trafficKey = `${dataKey}-${filterRevision}`;

  return (
    <>
      <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mb-1.5 text-3xl font-bold text-white">Logs</h1>
          <p className="text-sm text-slate-400">Cloudflare Gateway traffic retained for 365 days.</p>
        </div>
        <LogFetchControl onFinished={refreshLogs} />
      </header>
      <Tabs.Root value={view} onValueChange={(value: LogView) => setView(value)}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <Tabs.List aria-label="Gateway log sections" className="flex max-w-full flex-wrap gap-1 rounded-xl border border-white/8 bg-white/3 p-1">
            {views.map(value => <Tabs.Tab key={value} value={value}
              className="rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-400 hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-orange-400 data-active:bg-orange-400/15 data-active:text-orange-300 sm:px-4 sm:text-sm">
              {value === 'overview' ? 'Overview' : value === 'history' ? 'Import history' : logLabels[value]}
            </Tabs.Tab>)}
          </Tabs.List>
          {view !== 'history' && <label className="flex items-center gap-2 text-slate-400">
            <CalendarDays aria-hidden size={16} />
            <span className="sr-only">Log date range</span>
            <select className="input-dark min-h-9 py-1.5 pr-3 text-sm [color-scheme:dark]" value={days}
              onChange={event => { setDays(Number(event.target.value) as GatewayLogRangeDays); setUntil(Date.now()); }}>
              {gatewayLogRangeDays.map(range => <option key={range} value={range}>{range === 1 ? 'Last 24 hours' : `Last ${range} days`}</option>)}
            </select>
          </label>}
        </div>
        {view !== 'history' && <div className="mb-4">
          <LogFilters filters={filters} onApply={next => { setFilters(next); setFilterRevision(value => value + 1); }} />
        </div>}
        {views.map(value => <Tabs.Panel className="space-y-4" key={value} value={value}>
          {value === 'history' ? <LogHistory /> :
            <LogTrafficPanel view={value} days={days} until={until} filters={filters} names={names} dataKey={dataKey} trafficKey={trafficKey} onSelect={setView} />}
        </Tabs.Panel>)}
      </Tabs.Root>
    </>
  );
}

export default function LogsPage() {
  return <AppLayout compactNavigation><LogsContent /></AppLayout>;
}
