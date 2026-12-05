'use client';

import { useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { ArrowDownUp, Copy, Pencil, Power } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { updateFirewallPolicy } from '@/lib/api';
import { toast } from '@/lib/toast';
import type { FirewallPolicy } from '@shared/types';

export function canManageGatewayPolicy(rule: FirewallPolicy) {
  return !!rule.revision && rule.filters?.length === 1 && ['dns', 'l4', 'http'].includes(rule.filters[0]);
}

export function GatewayRuleActions({ rule, onUpdated, onMove, disabled = false }: {
  rule: FirewallPolicy;
  onUpdated: (rule: FirewallPolicy) => void;
  onMove?: () => void;
  disabled?: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  if (!canManageGatewayPolicy(rule)) return null;
  const path = '/firewall/' + encodeURIComponent(rule.id);
  const verb = rule.enabled ? 'Disable' : 'Enable';
  const iconClass = 'btn-ghost inline-flex min-h-9 items-center gap-1.5 text-xs disabled:opacity-50';
  const emptyFilters = [!rule.traffic?.trim() && 'traffic', !rule.identity?.trim() && 'identity'].filter(Boolean);

  async function toggle() {
    if (!rule.revision || saving) return;
    setSaving(true);
    try {
      const { data } = await updateFirewallPolicy(rule.id, { revision: rule.revision, changes: { enabled: !rule.enabled } });
      if (!data.success || data.result?.id !== rule.id) throw new Error(data.message || 'Could not update Gateway rule status.');
      setConfirm(false);
      onUpdated(data.result);
      toast.success(data.result.enabled ? 'Gateway rule enabled.' : 'Gateway rule disabled.');
    } catch (error) {
      toast.failure(error, 'Could not update Gateway rule status.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Gateway rule actions">
      <Link href={path + '/edit'} className={iconClass}><Pencil className="size-3.5" /> Edit</Link>
      <Link href={path + '/clone'} className={iconClass}><Copy className="size-3.5" /> Clone</Link>
      <button type="button" className={iconClass} disabled={disabled} onClick={() => setConfirm(true)}><Power className="size-3.5" /> {verb}</button>
      {onMove && <button type="button" className={iconClass} disabled={disabled} onClick={onMove}><ArrowDownUp className="size-3.5" /> Move</button>}
      {confirm && createPortal(<Modal isOpen title={`${verb} Gateway rule`} onClose={() => { if (!saving) setConfirm(false); }} footer={
        <div className="flex justify-end gap-3">
          <button type="button" className="btn-ghost" disabled={saving} onClick={() => setConfirm(false)}>Cancel</button>
          <button type="button" className="btn-orange" disabled={saving} onClick={toggle}>{saving ? 'Saving…' : verb + ' rule'}</button>
        </div>
      }>
        <p className="text-sm text-slate-300"><strong className="text-white">{rule.name}</strong> {rule.enabled
          ? 'will stop being enforced. Traffic can reach other rules in this layer.'
          : `will become eligible for enforcement at precedence ${rule.precedence}.`}</p>
        {!rule.enabled && emptyFilters.length > 0 && (
          <p className="mt-3 text-sm text-amber-300">Empty {emptyFilters.join(' and ')} {emptyFilters.length > 1 ? 'filters match' : 'filter matches'} any value.</p>
        )}
      </Modal>, document.body)}
    </div>
  );
}
