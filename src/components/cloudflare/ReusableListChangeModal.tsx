'use client';

import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { previewGatewayListChange, updateGatewayList } from '@/lib/api';
import { Modal } from '@/components/ui/Modal';
import type { ReusableList, ReusableListChange, ReusableListChangePreview } from '@shared/types';
import ResourceReferences from './ResourceReferences';

export default function ReusableListChangeModal({ id, change, initialPreview, onClose, onSaved }: {
  id: string;
  change: ReusableListChange;
  initialPreview?: ReusableListChangePreview;
  onClose: () => void;
  onSaved: (list: ReusableList) => void;
}) {
  const [preview, setPreview] = useState(initialPreview);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const removal = !!change.remove?.length;

  useEffect(() => {
    if (attempt === 0 && initialPreview) return;
    const controller = new AbortController();
    previewGatewayListChange(id, change, controller.signal).then(({ data }) => {
      if (!data.success || !data.result?.confirmation) throw new Error(data.message || 'CloudGate could not check the list change.');
      if (!controller.signal.aborted) setPreview(data.result);
    }).catch(error => {
      if (!controller.signal.aborted) setError(errorMessage(error));
    });
    return () => controller.abort();
  }, [attempt, change, id, initialPreview]);

  async function save() {
    if (saving || !preview) return;
    setSaving(true);
    try {
      const { data } = await updateGatewayList(id, {
        ...change,
        confirmation: preview.confirmation,
        ...(preview.references.length > 0 && { acknowledgeReferences: true }),
      });
      if (!data.success || data.result?.id !== id) throw new Error(data.message || 'Cloudflare could not confirm the list change.');
      onSaved(data.result);
    } catch (error) {
      setPreview(undefined);
      setError(errorMessage(error));
    } finally { setSaving(false); }
  }

  return <Modal isOpen title={removal ? 'Review entry removal' : 'Review new list entry'} maxWidth="lg"
    onClose={() => { if (!saving) onClose(); }} footer={
      <div className="flex flex-wrap justify-end gap-3">
        <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>Cancel</button>
        {error && <button type="button" className="btn-ghost" onClick={() => {
          setError('');
          setAttempt(value => value + 1);
        }}>Recheck dependencies</button>}
        <button type="button" disabled={!preview || saving} onClick={save}
          className={removal ? 'rounded-xl bg-red-500 px-4 py-2 font-bold text-white enabled:hover:bg-red-600 disabled:opacity-50' : 'btn-orange disabled:opacity-50'}>
          {saving ? 'Saving…' : removal ? 'Remove entry' : 'Add entry'}
        </button>
      </div>
    }>
    <div className="space-y-3 text-sm text-slate-300" aria-live="polite">
      <p className="break-all font-medium text-white">{(removal ? change.remove : change.append?.map(item => item.value))?.join(', ')}</p>
      {!preview && !error && <p>Checking where this list is used in Cloudflare…</p>}
      {error && <p className="text-amber-300">{error}</p>}
      {preview && <>
        {preview.references.length > 0 ? <>
          <p>These Cloudflare resources use this list. Changing its entries can affect who or what they match.</p>
          <ResourceReferences references={preview.references} />
        </> : <p>CloudGate found no linked policies or resources.</p>}
        {preview.remainingCount === 0 && <p className="rounded-lg border border-amber-500/30 p-3 text-amber-300">Removing this entry will leave the list empty.</p>}
      </>}
    </div>
  </Modal>;
}

function errorMessage(error: unknown) {
  const message = isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : error instanceof Error ? error.message : undefined;
  return message || 'CloudGate could not verify this list change.';
}
