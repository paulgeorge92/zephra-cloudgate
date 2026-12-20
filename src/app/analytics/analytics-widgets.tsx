'use client';

import { useEffect, useMemo, useState } from 'react';
import { getAnalyticsRanking } from '@/lib/api';
import type { AnalyticsAggregateValue, AnalyticsOverviewResult, AnalyticsRankingResult, AnalyticsReadinessQuery } from '@shared/types';

export const formatCount = (value: string | number | null | undefined) => value == null || value === '' || !Number.isFinite(Number(value)) ? '—' : new Intl.NumberFormat(undefined, { notation: Math.abs(Number(value)) >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(Number(value));
export const formatBytes = (value: string | number | null | undefined) => {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let n = Number(value), i = 0;
  while (Math.abs(n) >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: n >= 100 ? 0 : 1 }).format(n)} ${units[i]}`;
};
export const measureBytes = (row: Pick<AnalyticsAggregateValue, 'uploadBytes' | 'downloadBytes'>) => Number(row.uploadBytes) + Number(row.downloadBytes);
export const total = (rows: AnalyticsAggregateValue[] | undefined, dataset: string, field: 'events' | 'blocked' | 'uploadBytes' | 'downloadBytes') => rows?.filter(row => row.dataset === dataset).reduce((sum, row) => sum + Number(row[field]), 0) ?? 0;
export const available = (scope: AnalyticsOverviewResult['scope'] | null | undefined, dataset?: string) => !!scope && scope.status !== 'unavailable' && (!dataset || scope.sourceCoverage[dataset] !== 'unknown');

export function Panel({ title, subtitle, children, span = 4, solid = false, action }: { title: string; subtitle?: string; children: React.ReactNode; span?: 4 | 5 | 6 | 7 | 8 | 12; solid?: boolean; action?: React.ReactNode }) {
  return <section className={`analytics2-panel analytics2-span-${span}${solid ? ' solid' : ''}`}><div className="analytics2-panel-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>{children}</section>;
}
export function Kpis({ children }: { children: React.ReactNode }) { return <div className="analytics2-kpis">{children}</div>; }
export function Kpi({ label, value, detail, onClick }: { label: string; value: string; detail?: string; onClick?: () => void }) {
  const content = <><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</>;
  return onClick ? <button type="button" className="analytics2-kpi" onClick={onClick}>{content}</button> : <div className="analytics2-kpi">{content}</div>;
}
export function Grid({ children }: { children: React.ReactNode }) { return <div className="analytics2-grid">{children}</div>; }
export function Empty({ message = 'No observed activity in this published scope.' }: { message?: string }) { return <div className="analytics2-empty">{message}</div>; }
export function RankList({ ranking, metric = 'bytes', limit = 5, onSelect, footer }: { ranking?: AnalyticsRankingResult | null; metric?: 'bytes' | 'events' | 'blocked'; limit?: number; onSelect?: (row: AnalyticsRankingResult['entries'][number]) => void; footer?: React.ReactNode }) {
  const entries = ranking?.entries.slice(0, limit) ?? []; if (!entries.length) return <Empty />;
  const value = (row: typeof entries[number]) => metric === 'bytes' ? measureBytes(row) : Number(row[metric]);
  const max = Math.max(1, ...entries.map(value));
  return <><div>{entries.map(row => <button key={row.key} type="button" className="analytics2-rank" onClick={() => onSelect?.(row)} disabled={!onSelect}><span className="truncate">{row.label}</span><span className="analytics2-number">{metric === 'bytes' ? formatBytes(value(row)) : formatCount(value(row))}</span><span className="analytics2-track"><i style={{ width: `${Math.max(2, value(row) / max * 100)}%` }} /></span></button>)}</div>{footer}</>;
}

type Point = { key: string; first: number; second: number };
function labelDate(value: string) { const ms = Number(value); const hourly = Number.isFinite(ms) && ms > 1e11; const date = new Date(hourly ? ms : value + 'T00:00:00Z'); return Number.isNaN(date.getTime()) ? value : hourly ? date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }); }
export function TrendChart({ entries, mode = 'bytes', dataset, label = 'Network activity' }: { entries: AnalyticsAggregateValue[]; mode?: 'bytes' | 'events' | 'blocked'; dataset?: string; label?: string }) {
  const points = useMemo(() => { const byKey = new Map<string, Point>(); for (const row of entries) { if (dataset && row.dataset !== dataset) continue; if (!dataset && mode !== 'bytes' && row.dataset === 'sessions') continue; const point = byKey.get(row.key) ?? { key: row.key, first: 0, second: 0 }; point.first += mode === 'bytes' ? Number(row.downloadBytes) : Number(row[mode]); if (mode === 'bytes') point.second += Number(row.uploadBytes); byKey.set(row.key, point); } return [...byKey.values()].sort((a,b) => a.key.localeCompare(b.key)); }, [entries, dataset, mode]);
  if (!points.length) return <Empty message="No published trend values for this scope." />;
  const max = Math.max(1, ...points.map(p => Math.max(p.first, p.second))); const width = 680, height = 210, left = 66, right = 16, top = 16, bottom = 34;
  const x = (index: number) => left + (width-left-right) * index / Math.max(1, points.length-1);
  const y = (value: number) => top + (height-top-bottom) * (1-value/max);
  const line = (key: 'first' | 'second') => points.map((point,index) => `${x(index)},${y(point[key])}`).join(' ');
  const format = mode === 'bytes' ? formatBytes : formatCount;
  return <><div className="analytics2-legend"><span><i className="analytics2-swatch" style={{ background: 'var(--z-chart-2)' }} />{mode === 'bytes' ? 'Download' : mode === 'blocked' ? 'Blocked events' : 'Events'} · {format(points.reduce((sum,p)=>sum+p.first,0))}</span>{mode === 'bytes' && <span><i className="analytics2-swatch" style={{ background: 'var(--z-chart-1)' }} />Upload · {formatBytes(points.reduce((sum,p)=>sum+p.second,0))}</span>}</div><div className="analytics2-chart-scroll" tabIndex={0} role="region" aria-label={`${label} chart`}><svg className="analytics2-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${label} over the selected period`}>{[0,1,2,3,4].map(i => { const v = max*i/4; return <g key={i}><line x1={left} y1={y(v)} x2={width-right} y2={y(v)} /><text x={left-8} y={y(v)+4} textAnchor="end">{format(Math.round(v))}</text></g>; })}<polyline points={line('first')} fill="none" stroke="var(--z-chart-2)" strokeWidth="2.5" strokeLinejoin="round" />{mode === 'bytes' && <polyline points={line('second')} fill="none" stroke="var(--z-chart-1)" strokeWidth="2.5" strokeLinejoin="round" />}{points.map((p,i) => <g key={p.key}><circle cx={x(i)} cy={y(p.first)} r="3" fill="var(--z-chart-2)"><title>{`${labelDate(p.key)}: ${format(p.first)}${mode === 'bytes' ? ` download, ${formatBytes(p.second)} upload` : ''}`}</title></circle>{i % Math.max(1,Math.ceil(points.length/7)) === 0 && <text x={x(i)} y={height-9} textAnchor="middle">{labelDate(p.key)}</text>}</g>)}</svg></div><details className="analytics2-chart-data"><summary>View chart data</summary><div className="analytics2-table-wrap"><table className="analytics2-table"><thead><tr><th>Period</th><th>{mode === 'bytes' ? 'Download' : 'Events'}</th>{mode === 'bytes' && <th>Upload</th>}</tr></thead><tbody>{points.map(p => <tr key={p.key}><td>{labelDate(p.key)}</td><td>{format(p.first)}</td>{mode === 'bytes' && <td>{formatBytes(p.second)}</td>}</tr>)}</tbody></table></div></details></>;
}

const buckets = [{ key: 'configured', label: 'Configured services', color: 'var(--z-chart-1)' }, { key: 'other:internet', label: 'Other internet', color: 'var(--z-chart-2)' }, { key: 'other:private', label: 'Other private', color: 'var(--z-chart-3)' }, { key: 'ambiguous:service', label: 'Ambiguous', color: 'var(--z-chart-4)' }, { key: 'unknown:service', label: 'Unclassified', color: 'var(--z-chart-unknown)' }];
export function Composition({ rows, onSelect }: { rows: AnalyticsAggregateValue[]; onSelect?: (key: string, label: string) => void }) {
  const values = buckets.map(b => ({ ...b, value: measureBytes(rows.find(row => row.key === b.key) ?? { uploadBytes: '0', downloadBytes: '0' }) })); const sum = values.reduce((n,v) => n+v.value,0); let offset = 0;
  const gradient = values.map(v => { const begin = offset; offset += sum ? v.value/sum*100 : 0; return `${v.color} ${begin}% ${offset}%`; }).join(',');
  return <div className="analytics2-composition"><div className="analytics2-donut" role="img" aria-label={`Exclusive traffic composition: ${formatBytes(sum)}`} style={{ background: sum ? `conic-gradient(${gradient})` : 'var(--z-chart-unknown)' }}><div><strong>{formatBytes(sum)}</strong><small>Total</small></div></div><div className="analytics2-breakdown">{values.map(v => <button type="button" key={v.key} onClick={() => onSelect?.(v.key,v.label)} disabled={!onSelect}><span><i className="analytics2-swatch" style={{ background: v.color }} />{v.label}</span><span className="analytics2-number">{formatBytes(v.value)} · {sum ? (v.value/sum*100).toFixed(1) : '0.0'}%</span></button>)}</div></div>;
}

export function Heatmap({ rows, label = 'Gateway event incidence' }: { rows: { weekday: number; hour: number; dataset: string; events: string }[]; label?: string }) {
  if (!rows.length) return <Empty message="No published hourly activity for this scope." />;
  const values = Array.from({length:7},()=>Array(24).fill(0) as number[]); for (const row of rows) if (row.weekday >= 0 && row.weekday < 7 && row.hour >= 0 && row.hour < 24) values[(row.weekday+6)%7][row.hour] += Number(row.events);
  const max = Math.max(1,...values.flat()); const days = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  return <><div className="analytics2-heat-wrap" tabIndex={0} role="region" aria-label="Scrollable hourly activity heatmap"><div className="analytics2-heat"><span />{Array.from({length:24},(_,h)=><span key={h}>{h%4===0?String(h).padStart(2,'0'):''}</span>)}{values.map((day,i)=><div key={days[i]} style={{display:'contents'}}><span>{days[i]}</span>{day.map((n,h)=><button key={h} type="button" disabled title={`${days[i]} ${String(h).padStart(2,'0')}:00 · ${formatCount(n)} events`} aria-label={`${days[i]} ${h}:00, ${formatCount(n)} events`} style={{opacity:.2+.8*n/max}} />)}</div>)}</div></div><p className="analytics2-muted" style={{marginTop:8}}>{label} · local weekday and hour</p></>;
}

export function RankingTable({ title, subtitle, query, revision, dimension, dataset, metric = 'events', action, configuredOnly, onSelect, span = 12 }: { title: string; subtitle?: string; query: AnalyticsReadinessQuery; revision?: string; dimension: string; dataset: string; metric?: 'bytes' | 'events' | 'blocked'; action?: string; configuredOnly?: boolean; onSelect?: (row: AnalyticsRankingResult['entries'][number]) => void; span?: 6 | 7 | 12 }) {
  const [result,setResult] = useState<AnalyticsRankingResult | null>(null), [cursor,setCursor] = useState<string | undefined>(), [history,setHistory] = useState<string[]>([]), [sort,setSort] = useState<'desc'|'asc'|'name'>('desc'), [limit,setLimit] = useState(5), [error,setError] = useState('');
  const base = JSON.stringify({ query,revision,dimension,dataset,metric,action,configuredOnly,sort,limit,cursor });
  useEffect(() => { const controller = new AbortController(); getAnalyticsRanking({ ...query, revision, dimension,dataset,metric,action, configuredOnly: configuredOnly ? 'true' : undefined, sort,limit:String(limit),cursor },controller.signal).then(response => { if (!controller.signal.aborted) { setResult(response.data.result ?? null); setError(''); } }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Ranking unavailable.'); }); return () => controller.abort(); /* query identity is represented by base */ // eslint-disable-next-line react-hooks/exhaustive-deps
  },[base]);
  const next = () => { if (result?.nextCursor) { setHistory([...history,cursor ?? '']); setCursor(result.nextCursor); } };
  const previous = () => { if (history.length) { setCursor(history.at(-1) || undefined); setHistory(history.slice(0,-1)); } };
  const changeSort = (value: 'desc'|'asc'|'name') => { setSort(value); setCursor(undefined); setHistory([]); };
  const changeLimit = () => { setLimit(limit===5?10:5); setCursor(undefined); setHistory([]); };
  const rows = result?.entries ?? [], start = history.length*limit;
  return <Panel title={title} subtitle={subtitle} span={span} solid><div className="analytics2-table-wrap" tabIndex={0} role="region" aria-label={`${title} table`}><table className="analytics2-table"><thead><tr><th aria-sort={sort==='name'?'ascending':'none'}><button type="button" onClick={()=>changeSort('name')}>Name ↕</button></th><th>Observed devices</th><th>Last observed</th><th aria-sort={sort==='asc'?'ascending':sort==='desc'?'descending':'none'}><button type="button" onClick={()=>changeSort(sort==='desc'?'asc':'desc')}>Value ↕</button></th></tr></thead><tbody>{rows.length ? rows.map(row => <tr key={row.key}><td><button type="button" onClick={()=>onSelect?.(row)} disabled={!onSelect}>{row.label}</button></td><td>{formatCount(row.activeDevices)}</td><td>{row.lastObservedAt ? new Date(row.lastObservedAt).toLocaleDateString(undefined,{day:'numeric',month:'short'}) : '—'}</td><td className="analytics2-number">{metric==='bytes'?formatBytes(measureBytes(row)):formatCount(row[metric])}</td></tr>) : <tr><td colSpan={4}>{error || 'No observed activity'}</td></tr>}</tbody></table></div><div className="analytics2-pager"><small>{rows.length ? `${start+1}–${start+rows.length} of ${formatCount(result?.totalRows)}` : '0 results'}</small><div><button type="button" className="analytics2-link" onClick={changeLimit}>{limit===5?'Show 10':'Show 5'}</button><button type="button" className="analytics2-btn" onClick={previous} disabled={!history.length}>Previous</button><button type="button" className="analytics2-btn" onClick={next} disabled={!result?.nextCursor}>Next</button></div></div></Panel>;
}
