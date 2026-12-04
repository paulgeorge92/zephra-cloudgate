'use client';

import { useCallback, useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { RefreshCw } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { toast } from '@/lib/toast';
import { applyTunnelHostnameChange, previewTunnelHostnameChange } from '@/lib/api';
import type { TunnelHostnameChange, TunnelHostnamePreview } from '@shared/types';

export default function TunnelHostnameModal({ tunnelId, rule, action, onClose, onSaved }: {
  tunnelId: string;
  rule: TunnelHostnameChange['rule'];
  action: TunnelHostnameChange['action'];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [hostname, setHostname] = useState(rule.hostname);
  const [service, setService] = useState(rule.service);
  const [review, setReview] = useState<{ change: TunnelHostnameChange; impact: TunnelHostnamePreview }>();
  const [deleteIds, setDeleteIds] = useState<string[]>([]);
  const [pending, setPending] = useState<'preview' | 'save'>();
  const [error, setError] = useState('');

  const preview = useCallback(async (change: TunnelHostnameChange) => {
    setError('');
    setPending('preview');
    try {
      const { data } = await previewTunnelHostnameChange(tunnelId, change);
      if (!data.success || !data.result) throw new Error('Could not load hostname impact.');
      setReview({ change, impact: data.result });
      setDeleteIds([]);
    } catch (error) {
      setError(message(error, 'Could not load hostname impact.'));
    } finally {
      setPending(undefined);
    }
  }, [tunnelId]);

  useEffect(() => {
    if (action === 'delete') void preview({ action, rule });
  }, [action, rule, preview]);

  const impact = review?.impact;
  async function confirmChange() {
    if (!review || pending) return;
    setError('');
    setPending('save');
    try {
      const { data } = await applyTunnelHostnameChange(tunnelId, {
        ...review.change, confirmation: review.impact.confirmation, deleteApplicationIds: deleteIds,
      });
      if (!data.success || !data.result?.changed) throw new Error('Could not apply the hostname change.');
      toast.success(action === 'delete' ? 'Public hostname deleted.' : 'Public hostname updated.');
      onSaved();
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 409) setReview(undefined);
      toast.failure(error, 'Could not apply the hostname change.');
    } finally {
      setPending(undefined);
    }
  }

  function updateField(value: string, setter: (value: string) => void) {
    setter(value);
    setReview(undefined);
    setError('');
  }

  const isDelete = action === 'delete';
  const canReview = !pending && (isDelete || (!!hostname.trim() && !!service.trim()));
  return (
    <Modal isOpen onClose={() => { if (pending !== 'save') onClose(); }}
      title={isDelete ? 'Delete Public Hostname' : 'Edit Public Hostname'} maxWidth="xl"
      footer={<div className="flex justify-end gap-2">
        <button type="button" className="btn-ghost" disabled={pending === 'save'} onClick={onClose}>Cancel</button>
        {impact ? (
          <button type="button" disabled={!!pending}
            className={isDelete ? 'rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50' : 'btn-orange disabled:opacity-50'}
            onClick={() => void confirmChange()}>
            {pending === 'save' ? 'Applying…' : isDelete ? 'Delete Hostname' : 'Save Changes'}
          </button>
        ) : (
          <button type="button" className="btn-orange disabled:opacity-50" disabled={!canReview}
            onClick={() => void preview({ action, rule, replacement: isDelete ? undefined : { hostname, service } })}>
            {pending === 'preview' ? 'Checking…' : 'Review Impact'}
          </button>
        )}
      </div>}>
      <div className="max-h-[56vh] space-y-4 overflow-y-auto pr-1">
        {isDelete ? <p className="break-all font-mono text-sm text-white">{rule.hostname}{rule.path || ''}</p> : (
          <fieldset disabled={!!pending} className="space-y-3">
            <label className="block text-sm text-slate-200">Public hostname
              <input value={hostname} onChange={event => updateField(event.target.value, setHostname)} className="input-glass mt-1 font-mono" />
            </label>
            <label className="block text-sm text-slate-200">Origin URL
              <input value={service} onChange={event => updateField(event.target.value, setService)} className="input-glass mt-1 font-mono" />
            </label>
          </fieldset>
        )}
        {pending === 'preview' && <p role="status" className="flex items-center gap-2 text-sm text-slate-300">
          <RefreshCw className="h-4 w-4 animate-spin" /> Checking DNS and affected applications…
        </p>}
        {error && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-400/10 p-3 text-sm text-red-300">{error}</p>}
        {impact && <>
          <div className="space-y-1 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-100">
            {impact.dnsToCreate && <p>Create tunnel DNS for <strong>{impact.dnsToCreate}</strong>.</p>}
            {impact.dnsToRemove && <p>Remove tunnel DNS for <strong>{impact.dnsToRemove}</strong>.</p>}
            {!impact.dnsToRemove && !impact.dnsToCreate && <p>Existing DNS records are kept.</p>}
            {isDelete && <p>Remove {impact.removedRuleCount} tunnel {impact.removedRuleCount === 1 ? 'rule' : 'rules'} for this hostname.</p>}
          </div>
          {isDelete && <div className="space-y-2">
            <h3 className="text-sm font-semibold text-white">Cloudflare Access changes</h3>
            {impact.accessApplications.length === 0 && <p className="text-sm text-slate-400">No Access apps list this exact hostname.</p>}
            {impact.accessApplications.map(app => (
              <div key={app.id} className="space-y-1 rounded-lg border border-white/10 p-3 text-sm">
                <p className="font-semibold text-white">{app.name}</p>
                <p className="text-slate-400">{app.action === 'delete' ? 'Delete this Access app' : 'Remove this hostname and keep the other destinations'}</p>
              </div>
            ))}
          </div>}
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-white">Affected applications</h3>
            {impact.applications.length === 0 && <p className="text-sm text-slate-400">No CloudGate applications use this hostname.</p>}
            {impact.applications.map(app => (
              <div key={app.id} className="space-y-1 rounded-lg border border-white/10 p-3 text-sm">
                <p className="font-semibold text-white">{app.name}</p>
                {app.otherHostnames.length > 0 && <p className="break-words text-slate-400">Other hostnames kept: {app.otherHostnames.join(', ')}</p>}
                {app.canDelete && <label className="flex items-center gap-2 text-slate-200">
                  <input type="checkbox" checked={deleteIds.includes(app.id)} disabled={!!pending}
                    onChange={event => setDeleteIds(ids => event.target.checked ? [...ids, app.id] : ids.filter(id => id !== app.id))} />
                  Delete this CloudGate application record
                </label>}
                {app.canDelete && !deleteIds.includes(app.id) && <p className="text-slate-400">
                  {isDelete ? 'Keep this application as Local.' : 'Keep this application and link it to the replacement hostname.'}
                </p>}
              </div>
            ))}
          </div>
        </>}
      </div>
    </Modal>
  );
}

function message(error: unknown, fallback: string) {
  return isAxiosError<{ message?: string }>(error) ? error.response?.data?.message || fallback : fallback;
}
