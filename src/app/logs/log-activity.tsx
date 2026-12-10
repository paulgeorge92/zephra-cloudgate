'use client';

import { Dialog } from '@base-ui/react/dialog';
import { ArrowLeft, Columns3, Download, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatGatewayLogTime } from '@shared/gateway-log-time';
import type { GatewayLogCategory, GatewayLogEvent, GatewayLogFilters, GatewayLogGroupMode, GatewayLogRangeDays } from '@shared/types';
import { columnLabels, defaultColumns, gatewayLogCell, gatewayLogExportLimits, optionalColumns, type GatewayLogColumn as Column } from '@shared/gateway-log-columns';
import { exportGatewayLogEvents, getGatewayLogEvents, getGatewayLogGroups } from '@/lib/api';
import { toast } from '@/lib/toast';
import LogDetail from './log-detail';
import { LogPager, useLogPager } from './log-pagination';
import { drilldownName, LogAction, LogError, LogPolicy, logCounts, logLabels, type LogDrilldown, type LogNames } from './log-ui';

function sessionKey(category: GatewayLogCategory) {
  return `cloudgate.gateway-log-columns.v1.${category}`;
}

function savedColumns(category: GatewayLogCategory): Column[] {
  try {
    const values: unknown = JSON.parse(sessionStorage.getItem(sessionKey(category)) ?? '[]');
    return Array.isArray(values) ? optionalColumns[category].filter(column => values.includes(column)) : [];
  } catch {
    return [];
  }
}

function displayCell(column: Column, event: GatewayLogEvent, names: LogNames, open: () => void) {
  switch (column) {
    case 'time': {
      const time = formatGatewayLogTime(event.observedAt, true);
      return <button type="button" className="whitespace-nowrap text-slate-200 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-orange-400"
        aria-label={`View event at ${time}`} onClick={click => { click.stopPropagation(); open(); }}>
        <time dateTime={event.observedAt}>{time}</time>
      </button>;
    }
    case 'action': return <LogAction action={event.decision} />;
    case 'policy':
    case 'policyName': return <LogPolicy id={event.policyId} names={names} recordedName={event.policyName} />;
    case 'url': return event.category === 'http' && event.url ? <button type="button"
      className="max-w-72 truncate text-left text-orange-300 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-orange-400"
      title={event.url} aria-label={`View URL details for ${event.url}`} onClick={click => { click.stopPropagation(); open(); }}>
      {event.url}
    </button> : null;
    default: return gatewayLogCell(column, event, names);
  }
}

function ColumnsPicker({ category, selected, onApply }: { category: GatewayLogCategory; selected: Column[]; onApply: (columns: Column[]) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Column[]>([]);
  return <Dialog.Root open={open} onOpenChange={value => { if (value) setDraft(selected); setOpen(value); }}>
    <Dialog.Trigger className="btn-ghost inline-flex items-center gap-2 px-3 py-2 text-xs">
      <Columns3 aria-hidden size={15} /> Columns
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
      <Dialog.Popup className="glass-panel fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain bg-[#111216] p-5 shadow-2xl">
        <div className="mb-2 flex items-center justify-between gap-3">
          <Dialog.Title className="text-lg font-semibold text-white">{logLabels[category]} columns</Dialog.Title>
          <Dialog.Close aria-label="Close columns" className="rounded-lg p-2 text-slate-400 hover:bg-white/8 hover:text-white"><X aria-hidden size={16} /></Dialog.Close>
        </div>
        <Dialog.Description className="text-sm text-slate-400">Add columns for this browser tab session.</Dialog.Description>
        <fieldset className="my-4 space-y-2">
          <legend className="sr-only">Additional columns</legend>
          {optionalColumns[category].map(column => <label key={column} className="flex items-center gap-3 rounded-lg border border-white/8 px-3 py-2 text-sm text-slate-200">
            <input type="checkbox" className="size-4 accent-orange-400" checked={draft.includes(column)}
              onChange={event => setDraft(previous => event.target.checked ? [...previous, column] : previous.filter(value => value !== column))} />
            {columnLabels[column]}
          </label>)}
        </fieldset>
        <div className="flex items-center justify-between gap-3">
          <button type="button" onClick={() => setDraft([])} className="btn-ghost px-3 py-2 text-sm">Reset</button>
          <button type="button" onClick={() => { onApply(optionalColumns[category].filter(column => draft.includes(column))); setOpen(false); }}
            className="btn-orange px-3 py-2 text-sm">Apply</button>
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}

type ActivityProps = {
  category: GatewayLogCategory; days: GatewayLogRangeDays; until: number; names: LogNames; filters: GatewayLogFilters;
  onReady: () => void;
};

function EventTable({ category, days, until, names, filters, group, onReady }: ActivityProps & {
  group?: { mode: GatewayLogGroupMode; key: string };
}) {
  const [additional, setAdditional] = useState(() => savedColumns(category));
  const [event, setEvent] = useState<GatewayLogEvent>();
  const [exporting, setExporting] = useState(false);
  const columns = [...defaultColumns[category], ...additional];
  const label = logLabels[category];
  const load = useCallback((cursor: string | undefined, signal: AbortSignal) =>
    getGatewayLogEvents(category, cursor, signal, days, until, filters, group), [category, days, until, filters, group]);
  const paging = useLogPager(load);
  const page = paging.page;
  useEffect(() => { if (page) onReady(); }, [page, onReady]);
  const exportRangeTooLong = days > gatewayLogExportLimits.days;

  async function downloadCsv() {
    setExporting(true);
    try {
      const { data, headers } = await exportGatewayLogEvents(category, days, until, filters, columns, group);
      if (typeof data !== 'string' || !String(headers['content-type']).startsWith('text/csv')) {
        throw new Error('CloudGate did not receive a CSV export.');
      }
      const csv = data.startsWith('\uFEFF') ? data : '\uFEFF' + data;
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const download = document.createElement('a');
      download.href = url;
      download.download = `gateway-${category}.csv`;
      document.body.append(download);
      download.click();
      download.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      toast.success(`${label} CSV download started.`);
    } catch (error) {
      toast.failure(error, `CloudGate could not export ${label} events.`);
    } finally {
      setExporting(false);
    }
  }

  function apply(columns: Column[]) {
    setAdditional(columns);
    try { sessionStorage.setItem(sessionKey(category), JSON.stringify(columns)); } catch { /* Current selections remain available in memory. */ }
  }

  return <section aria-labelledby={`log-table-${category}`} className="glass-panel min-w-0 overflow-hidden">
    <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
      <div>
        <h2 id={`log-table-${category}`} className="text-lg font-semibold text-white">{label} events</h2>
        {group && <p className="mt-0.5 break-all text-xs text-slate-400">{group.key || 'Unidentified target'}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {exportRangeTooLong && <span className="text-xs text-slate-400">Up to {gatewayLogExportLimits.days} days per export</span>}
        <button type="button" onClick={downloadCsv} disabled={exporting || exportRangeTooLong || !page || page === 'error'}
          className="btn-ghost inline-flex items-center gap-2 px-3 py-2 text-xs disabled:opacity-50">
          <Download aria-hidden size={15} /> {exporting ? 'Exporting…' : 'Export CSV'}
        </button>
        <ColumnsPicker category={category} selected={additional} onApply={apply} />
      </div>
    </header>
    {page === 'error' ? <div className="px-4 pb-4"><LogError message={`CloudGate could not load ${label} events.`} retry={paging.retry} /></div> :
      !page ? <p role="status" className="px-4 pb-5 text-sm text-slate-400">Loading {label} events…</p> : <>
        {page.events.length ? (
          <div className="overflow-x-auto" role="region" aria-label={`${label} event table`} tabIndex={0}>
            <table className="w-full text-left text-xs">
              <thead className="border-y border-white/8 bg-white/3 text-slate-400">
                <tr>{columns.map(column => <th key={column} scope="col" className="whitespace-nowrap px-4 py-3 font-semibold">{columnLabels[column]}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {page.events.map(row => <tr key={row.id} className="cursor-pointer text-slate-300 hover:bg-white/4" onClick={() => setEvent(row)}>
                  {columns.map(column => <td key={column} className="max-w-80 break-words px-4 py-3">
                    {displayCell(column, row, names, () => setEvent(row)) ?? '—'}
                  </td>)}
                </tr>)}
              </tbody>
            </table>
          </div>
        ) : <p className="px-4 pb-5 text-sm text-slate-400">No imported {label} events in this range.</p>}
        <LogPager label={`${label} event pages`} previous={paging.hasPrevious ? paging.previous : undefined}
          next={page.nextCursor ? () => paging.next(page.nextCursor!) : undefined} />
      </>}
    {event && <LogDetail key={event.id} event={event} names={names} onClose={() => setEvent(undefined)} />}
  </section>;
}

function GroupTable({ category, days, until, filters, mode, onSelect, onReady }: Pick<ActivityProps, 'category' | 'days' | 'until' | 'filters' | 'onReady'> & {
  mode: GatewayLogGroupMode; onSelect: (key: string) => void;
}) {
  const load = useCallback((cursor: string | undefined, signal: AbortSignal) =>
    getGatewayLogGroups(category, mode, cursor, signal, days, until, filters), [category, mode, days, until, filters]);
  const paging = useLogPager(load);
  const page = paging.page;
  useEffect(() => { if (page) onReady(); }, [page, onReady]);
  const title = mode === 'hostname' ? 'Hostname' : 'Domain';
  return <section aria-labelledby={`log-groups-${category}`} className="glass-panel min-w-0 overflow-hidden">
    <h2 id={`log-groups-${category}`} className="px-4 py-4 text-lg font-semibold text-white">{logLabels[category]} groups</h2>
    {page === 'error' ? <div className="px-4 pb-4"><LogError message="CloudGate could not load the event groups." retry={paging.retry} /></div> :
      !page ? <p role="status" className="px-4 pb-5 text-sm text-slate-400">Loading groups…</p> : <>
        {page.groups.length ? <div className="overflow-x-auto" role="region" aria-label={`${logLabels[category]} groups table`} tabIndex={0}>
          <table className="w-full text-left text-xs">
            <thead className="border-y border-white/8 bg-white/3 text-slate-400">
              <tr>{[title, 'Events', 'Blocked', 'Latest event (IST)'].map(label => <th key={label} scope="col"
                className="whitespace-nowrap px-4 py-3 font-semibold">{label}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {page.groups.map(group => <tr key={group.key || 'unidentified:'} className="text-slate-300 hover:bg-white/4">
                <td className="max-w-80 break-all px-4 py-3">
                  <button type="button" onClick={() => onSelect(group.key)} className="text-left text-orange-300 underline-offset-4 hover:underline">
                    {group.key || 'Unidentified target'}
                  </button>
                </td>
                <td className="px-4 py-3 tabular-nums">{logCounts.format(group.count)}</td>
                <td className="px-4 py-3 tabular-nums">{logCounts.format(group.blockedCount)}</td>
                <td className="whitespace-nowrap px-4 py-3"><time dateTime={group.latestAt}>{formatGatewayLogTime(group.latestAt, true)}</time></td>
              </tr>)}
            </tbody>
          </table>
        </div> : <p className="px-4 pb-5 text-sm text-slate-400">No matching event groups in this range.</p>}
        <LogPager label="Group pages" previous={paging.hasPrevious ? paging.previous : undefined}
          next={page.nextCursor ? () => paging.next(page.nextCursor!) : undefined} />
      </>}
    </section>;
}

const drilldownLabel: Record<LogDrilldown['kind'], string> = {
  target: 'Target', blockedTarget: 'Blocked target', blockedUser: 'Blocked user', device: 'Device', policy: 'Blocking policy',
};

export default function LogActivity(props: ActivityProps & {
  dataKey: string; drilldown?: LogDrilldown; onClearDrilldown: () => void;
}) {
  const [mode, setMode] = useState<'events' | GatewayLogGroupMode>('events');
  const [selected, setSelected] = useState<string>();
  const group = useMemo(() => mode !== 'events' && selected !== undefined ? { mode, key: selected } : undefined, [mode, selected]);
  const { drilldown, names, onClearDrilldown } = props;
  return <div id={`log-events-${props.category}`} tabIndex={-1} className="scroll-mt-3 space-y-3">
    {drilldown && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-orange-400/20 bg-orange-400/8 px-3 py-2 text-xs"
      aria-label="Active ranking filter" role="group">
      <span className="min-w-0 break-all text-orange-200">
        {drilldownLabel[drilldown.kind]} · {drilldownName(drilldown.kind, drilldown.value, names)}
        {['blockedTarget', 'blockedUser', 'policy'].includes(drilldown.kind) && ' · Block'}
      </span>
      <button type="button" className="ml-auto shrink-0 p-1 text-slate-300 underline-offset-4 hover:text-white hover:underline"
        onClick={onClearDrilldown}>Clear ranking filter</button>
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label className="flex items-center gap-2 text-xs text-slate-400">
        Group events by
        <select value={mode} className="input-dark min-h-9 py-1.5 text-xs [color-scheme:dark]" onChange={event => {
          setMode(event.target.value as typeof mode);
          setSelected(undefined);
        }}>
          <option value="events">Individual events</option>
          <option value="hostname">Hostname</option>
          <option value="domain">Domain</option>
        </select>
      </label>
      {group && <button type="button" onClick={() => setSelected(undefined)} className="btn-ghost inline-flex items-center gap-2 px-3 py-2 text-xs">
        <ArrowLeft aria-hidden size={15} /> Back to groups
      </button>}
    </div>
    {mode !== 'events' && <div hidden={!!group}>
      <GroupTable key={`group-list-${props.dataKey}-${mode}`} {...props} mode={mode} onSelect={setSelected} />
    </div>}
    {(mode === 'events' || group) && <EventTable key={`event-list-${props.dataKey}-${mode}-${selected ?? ''}`} {...props} group={group} />}
  </div>;
}
