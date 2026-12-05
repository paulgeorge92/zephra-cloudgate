'use client';

import { useState } from 'react';
import { isAxiosError } from 'axios';
import { Modal } from '@/components/ui/Modal';
import { Select, SelectContent, SelectItem, SelectPortal, SelectTrigger } from '@/components/ui/select';
import { moveFirewallPolicy, previewFirewallMove } from '@/lib/api';
import { toast } from '@/lib/toast';
import type { FirewallPolicy, FirewallPolicyOrderPreview, MoveFirewallPolicy } from '@shared/types';

export function GatewayOrderDialog({ rule, anchors, onClose, onMoved, onRefresh }: {
  rule: FirewallPolicy;
  anchors: FirewallPolicy[];
  onClose: () => void;
  onMoved: (rules: FirewallPolicy[]) => void;
  onRefresh: () => Promise<void>;
}) {
  const [anchorId, setAnchorId] = useState('');
  const [position, setPosition] = useState<MoveFirewallPolicy['position']>('before');
  const [preview, setPreview] = useState<FirewallPolicyOrderPreview>();
  const [pending, setPending] = useState(false);
  const target = anchors.find(candidate => candidate.id === anchorId);

  async function submit() {
    if (!target || pending) return;
    setPending(true);
    const move = { id: rule.id, anchorId, position };
    try {
      if (!preview) {
        const { data } = await previewFirewallMove(move);
        if (!data.success || !data.result?.confirmation) throw new Error(data.message || 'Could not preview the Gateway rule order.');
        setPreview(data.result);
      } else {
        const { data } = await moveFirewallPolicy(move, preview.confirmation);
        if (!data.success || !Array.isArray(data.result)) throw new Error(data.message || 'Could not verify the Gateway rule order.');
        onMoved(data.result);
        toast.success('Gateway rule order updated.');
        onClose();
      }
    } catch (error) {
      toast.failure(error, 'Could not update the Gateway rule order.');
      if (preview || (isAxiosError(error) && error.response?.status === 409)) {
        await onRefresh();
        onClose();
      }
    } finally {
      setPending(false);
    }
  }

  return <Modal isOpen title="Move Gateway rule" maxWidth="xl" onClose={() => { if (!pending) onClose(); }} footer={
    <div className="flex flex-wrap justify-end gap-3">
      <button type="button" className="btn-ghost" disabled={pending} onClick={onClose}>Cancel</button>
      <button type="button" className="btn-orange" disabled={pending || !target} onClick={submit}>
        {pending ? 'Checking Cloudflare…' : preview ? 'Confirm move' : 'Preview order'}
      </button>
    </div>
  }>
    <div className="max-h-[55vh] space-y-4 overflow-auto">
      <p className="text-sm text-slate-300">Move <strong className="text-white">{rule.name}</strong> within the {rule.type} layer. Lower precedence numbers run earlier within the same enforcement phase.</p>
      <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
        <Select value={position} onValueChange={value => {
          if (value === 'before' || value === 'after') { setPosition(value); setPreview(undefined); }
        }} disabled={pending}>
          <SelectTrigger aria-label="Move position">{position === 'before' ? 'Before' : 'After'}</SelectTrigger>
          <SelectPortal><SelectContent><SelectItem value="before">Before</SelectItem><SelectItem value="after">After</SelectItem></SelectContent></SelectPortal>
        </Select>
        <Select value={anchorId} onValueChange={value => { setAnchorId(value ?? ''); setPreview(undefined); }} disabled={pending}>
          <SelectTrigger aria-label="Reference rule">{target?.name ?? 'Select a rule'}</SelectTrigger>
          <SelectPortal><SelectContent>{anchors.map(anchor => <SelectItem key={anchor.id} value={anchor.id}>{anchor.name} ({anchor.precedence})</SelectItem>)}</SelectContent></SelectPortal>
        </Select>
      </div>
      {preview && <div className="space-y-3">
        <h4 className="text-sm font-semibold text-white">Proposed order</h4>
        <ol className="space-y-1 rounded-xl border border-white/10 p-3 text-sm" aria-label="Proposed Gateway rule order">
          {preview.order.map(item => <li className={`flex justify-between gap-3 rounded p-1 ${item.id === rule.id ? 'bg-orange-500/10 font-semibold text-orange-300' : 'text-slate-300'}`} key={item.id}>
            <span>{item.name}</span><span>{item.precedence}</span>
          </li>)}
        </ol>
        {preview.changes.some(change => change.id !== rule.id) && (
          <div className="rounded-lg border border-white/10 p-3 text-sm text-slate-300">
            <h4 className="mb-1 font-semibold">Other precedence adjustments</h4>
            <ul>{preview.changes.filter(change => change.id !== rule.id).map(change => <li key={change.id}>{change.name} · {change.from} → {change.to}</li>)}</ul>
          </div>
        )}
      </div>}
    </div>
  </Modal>;
}
