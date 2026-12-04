'use client';

import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { RefreshCw, Trash2 } from 'lucide-react';
import type { ReferencedResourceKind, ResourceDeletionPreview } from '@shared/types';
import { confirmResourceDeletion, previewResourceDeletion } from '@/lib/api';
import { toast } from '@/lib/toast';
import { Modal } from '@/components/ui/Modal';

const labels = {
  'access-app': 'Access application',
  'access-policy': 'Access policy',
  'access-group': 'Access group',
  'gateway-rule': 'Gateway rule',
  'device-posture': 'Device posture check',
};

export default function ResourceDeletionModal({ kind, id, onClose, onDeleted }: {
  kind: ReferencedResourceKind;
  id: string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ preview: ResourceDeletionPreview } | { error: string }>();
  const [saving, setSaving] = useState(false);
  const title = kind === 'policy' ? 'Delete Policy' : 'Delete List';
  const preview = result && 'preview' in result ? result.preview : undefined;
  const error = result && 'error' in result ? result.error : undefined;
  const blocked = !!preview && (preview.references.length > 0 || !!preview.blocker || !preview.confirmation);

  useEffect(() => {
    const controller = new AbortController();
    previewResourceDeletion(kind, id, controller.signal).then(({ data }) => {
      if (!data.success || data.result?.id !== id) throw new Error(data.message || 'Could not check Cloudflare dependencies.');
      if (!controller.signal.aborted) setResult({ preview: data.result });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      const reason = isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : error instanceof Error ? error.message : undefined;
      setResult({ error: reason || 'Could not check Cloudflare dependencies. Refresh the check to try again.' });
    });
    return () => controller.abort();
  }, [attempt, id, kind]);

  function refresh() {
    setResult(undefined);
    setAttempt(value => value + 1);
  }

  async function confirm() {
    if (saving || !preview?.confirmation || blocked) return;
    setSaving(true);
    try {
      const { data } = await confirmResourceDeletion(kind, id, { confirmation: preview.confirmation });
      if (!data.success) throw new Error(data.message || 'Cloudflare could not confirm deletion.');
      toast.success(kind === 'policy' ? 'Access policy deleted.' : 'Gateway list deleted.');
      onDeleted();
    } catch (error) {
      toast.failure(error, 'Cloudflare could not confirm deletion.');
      refresh();
      setSaving(false);
    }
  }

  return (
    <Modal isOpen onClose={() => { if (!saving) onClose(); }} title={title} maxWidth="lg" footer={
      <div className="flex flex-wrap justify-end gap-3">
        <button type="button" onClick={onClose} disabled={saving} className="btn-ghost">Cancel</button>
        {(blocked || error) && <button type="button" onClick={refresh} disabled={saving} className="btn-ghost">Recheck dependencies</button>}
        <button type="button" onClick={() => void confirm()} disabled={saving || blocked || !preview?.confirmation}
          className="flex items-center gap-2 rounded-xl bg-red-500 px-4 py-2 font-bold text-white transition-colors enabled:hover:bg-red-600 disabled:opacity-50">
          {saving ? <RefreshCw className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
          {saving ? 'Deleting…' : title}
        </button>
      </div>
    }>
      <div className="space-y-3 text-sm text-slate-300" aria-live="polite">
        {!result && <p>Checking Cloudflare dependencies…</p>}
        {error && <p className="text-amber-300">{error}</p>}
        {preview && <>
          <p className="break-words font-semibold text-white">{preview.name}</p>
          {preview.blocker && <p className="text-amber-300">{preview.blocker}</p>}
          {blocked ? (
            <>
              {preview.references.length > 0 && <>
                <p>Resolve these references before deleting this resource.</p>
                <ul className="max-h-[40dvh] space-y-2 overflow-y-auto">
                  {preview.references.map(entry => (
                    <li key={JSON.stringify([entry.type, entry.zoneId, entry.id, entry.application])} className="rounded-lg border border-white/10 p-3">
                      <p className="break-words font-medium text-white">{entry.name}</p>
                      <p className="mt-1 text-xs text-slate-400">
                        {[labels[entry.type], entry.application, entry.zoneName].filter(Boolean).join(' · ')}
                      </p>
                      {!!entry.via?.length && <p className="mt-1 break-words text-xs text-slate-400">Via {entry.via.join(', ')}</p>}
                    </li>
                  ))}
                </ul>
              </>}
              {!preview.blocker && !preview.references.length && <p>Cloudflare dependencies could not be confirmed.</p>}
            </>
          ) : <p>No dependencies were found. Deleting permanently removes this {kind} from Cloudflare.</p>}
        </>}
      </div>
    </Modal>
  );
}
