'use client';

import { Dialog } from '@base-ui/react/dialog';
import { ChevronDown, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { getGatewayLogEventDetail } from '@/lib/api';
import { formatGatewayLogTime } from '@shared/gateway-log-time';
import type { GatewayLogDetailValue, GatewayLogEvent, GatewayLogEventDetail } from '@shared/types';
import { LogAction, LogError, LogPolicy, logLabels, type LogNames } from './log-ui';

const detailGroups = ['Traffic', 'Policy and action', 'Identity and device', 'Geography and network', 'Diagnostics', 'Sensitive details'] as const;
type DetailGroup = typeof detailGroups[number];

function fieldGroup(field: string): DetailGroup {
  if (/dlp|gen_ai|headers|file_|_file|referer|^source_ip$|source_internal_ip|user_agent|forensic/.test(field)) return 'Sensitive details';
  if (/^action|decision|policy|override|rule_id|rule_uuid|^blocked$|^is_isolated$|access_app/.test(field)) return 'Policy and action';
  if (/account|user_id|registration|device|email|last_authenticated/.test(field)) return 'Identity and device';
  if (/^(src_|dst_|source_|destination_|transport)|country|continent|colo|virtual_network|proxy_endpoint|metal/.test(field)) return 'Geography and network';
  if (/^(query|http_|sni|request_id|session_id|protocol|detected_protocol)|^datetime$/.test(field)) return 'Traffic';
  return 'Diagnostics';
}

const fieldLabels: Record<string, string> = {
  datetime: 'Event time (IST)', decision: 'Cloudflare decision', action_name: 'Cloudflare action name', action: 'Cloudflare action code',
  query_id: 'DNS query ID', session_id: 'Session ID', request_id: 'Request ID', device_id: 'Device ID',
  rcode: 'DNS response code', http_version_name: 'HTTP version name', dlp_match_context: 'DLP match context',
};

function fieldLabel(field: string) {
  const text = field.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
  return fieldLabels[field] ?? text.replace(/^./, character => character.toUpperCase());
}

function fieldValue(field: string, value: GatewayLogDetailValue) {
  if (value === '' || value === null) return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return <pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(value, null, 2)}</pre>;
  if ((field === 'datetime' || field === 'last_authenticated_at') && typeof value === 'string' && Number.isFinite(Date.parse(value))) {
    return <time dateTime={value}>{formatGatewayLogTime(value, true)}</time>;
  }
  return value;
}

function DetailItem({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid min-w-0 gap-1 py-2 sm:grid-cols-[minmax(9rem,0.8fr)_minmax(0,1.2fr)] sm:gap-3">
    <dt className="text-xs font-medium text-slate-400">{label}</dt>
    <dd className="min-w-0 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-100 [overflow-wrap:anywhere]">{children}</dd>
  </div>;
}

function UrlDetails({ url }: { url: string }) {
  const question = url.indexOf('?');
  const fragment = url.indexOf('#');
  const search = question !== -1 && (fragment === -1 || fragment > question)
    ? url.slice(question + 1, fragment === -1 ? undefined : fragment) : '';
  const parameters = Array.from(new URLSearchParams(search));
  return <section className="space-y-2 rounded-xl border border-orange-400/20 bg-orange-400/5 p-3" aria-label="Full URL">
    <h3 className="text-sm font-semibold text-white">Full URL</h3>
    <p className="break-all font-mono text-xs text-slate-200">{url}</p>
    {parameters.length > 0 && <>
      <h4 className="pt-2 text-xs font-semibold text-slate-400">Query parameters</h4>
      <dl className="divide-y divide-white/5">
        {parameters.map(([key, value], index) => <DetailItem label={key || 'Unnamed parameter'} key={index}>{value || '—'}</DetailItem>)}
      </dl>
    </>}
  </section>;
}

export default function LogDetail({ event, names, onClose }: { event: GatewayLogEvent; names: LogNames; onClose: () => void }) {
  const [detail, setDetail] = useState<GatewayLogEventDetail | 'error'>();
  const [revision, setRevision] = useState(0);
  const { category, id } = event;
  useEffect(() => {
    const controller = new AbortController();
    void getGatewayLogEventDetail(category, id, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setDetail(data.success && data.result ? data.result : 'error');
    }).catch(() => {
      if (!controller.signal.aborted) setDetail('error');
    });
    return () => controller.abort();
  }, [category, id, revision]);

  const title = category === 'dns' ? event.name : event.hostname || (category === 'network' ? event.destinationIp : null);
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
      <Dialog.Popup className="fixed inset-y-0 right-0 z-50 flex h-dvh w-full max-w-xl flex-col border-l border-white/12 bg-[#111216] shadow-2xl">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <Dialog.Title className="text-lg font-semibold text-white">{logLabels[category]} event details</Dialog.Title>
            <Dialog.Description className="mt-1 break-words text-sm text-slate-400">{title || formatGatewayLogTime(event.observedAt)}</Dialog.Description>
          </div>
          <Dialog.Close aria-label="Close event details" className="rounded-md p-2 text-slate-400 hover:bg-white/8 hover:text-white"><X aria-hidden size={19} /></Dialog.Close>
        </header>
        <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
          <dl className="divide-y divide-white/5 rounded-xl border border-white/8 px-3">
            <DetailItem label="Action"><LogAction action={event.decision} /></DetailItem>
            <DetailItem label="Policy"><LogPolicy id={event.policyId} names={names} /></DetailItem>
            {event.policyId && <DetailItem label="Policy ID"><code>{event.policyId}</code></DetailItem>}
            <DetailItem label="Device">{event.deviceId ? names.devices.get(event.deviceId.toLowerCase()) ?? event.deviceId : '—'}</DetailItem>
            <DetailItem label="Email">{event.email ?? '—'}</DetailItem>
            <DetailItem label="Time (IST)"><time dateTime={event.observedAt}>{formatGatewayLogTime(event.observedAt, true)}</time></DetailItem>
          </dl>
          {detail === 'error' ? <LogError message="CloudGate could not load the stored event."
            retry={() => { setDetail(undefined); setRevision(value => value + 1); }} /> :
            !detail ? <p role="status" className="text-sm text-slate-400">Loading event details…</p> : <>
              {category === 'http' && typeof detail.fields.url === 'string' && detail.fields.url && <UrlDetails url={detail.fields.url} />}
              {detailGroups.map(group => {
                const fields = Object.entries(detail.fields).filter(([field]) => field !== 'url' && fieldGroup(field) === group);
                if (!fields.length) return null;
                return <details key={group} open={group === 'Traffic'} className="rounded-xl border border-white/8 bg-white/2">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-3 text-sm font-semibold text-white">
                    {group}<ChevronDown aria-hidden size={15} className="text-slate-400" />
                  </summary>
                  <dl className="divide-y divide-white/5 border-t border-white/5 px-3">
                    {fields.map(([field, value]) => <DetailItem key={field} label={fieldLabel(field)}>{fieldValue(field, value)}</DetailItem>)}
                  </dl>
                </details>;
              })}
            </>}
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}
