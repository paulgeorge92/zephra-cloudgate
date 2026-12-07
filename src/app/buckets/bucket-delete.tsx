'use client';

import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { AlertTriangle, RefreshCw, Trash2 } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { deleteR2Bucket, getR2BucketDeletePreview } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';

type Check = 'checking' | 'empty' | 'nonempty' | { error: string };

export default function BucketDelete({ bucket, onClose, onDeleted }: {
  bucket: string; onClose: () => void; onDeleted: () => void;
}) {
  const [check, setCheck] = useState<Check>('checking');
  const [attempt, setAttempt] = useState(0);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void getR2BucketDeletePreview(bucket, controller.signal).then(({ data }) => {
      if (!data.success || typeof data.result?.empty !== 'boolean') throw new Error('Could not verify bucket contents.');
      if (!controller.signal.aborted) setCheck(data.result.empty ? 'empty' : 'nonempty');
    }).catch(() => {
      if (!controller.signal.aborted) setCheck({ error: 'CloudGate could not verify that this bucket is empty.' });
    });
    return () => controller.abort();
  }, [bucket, attempt]);

  async function remove() {
    if (check !== 'empty' || deleting) return;
    setDeleting(true);
    try {
      const { data } = await deleteR2Bucket(bucket);
      requireActionSuccess(data, 'CloudGate could not delete the bucket.');
      toast.success('Bucket deleted.');
      onDeleted();
    } catch (error) {
      const message: unknown = isAxiosError(error) ? error.response?.data?.message : undefined;
      setCheck({ error: typeof message === 'string' ? message : 'CloudGate could not delete this bucket.' });
      toast.failure(error, 'CloudGate could not delete this bucket.');
    } finally {
      setDeleting(false);
    }
  }

  return <Modal isOpen onClose={() => { if (!deleting) onClose(); }} title="Delete bucket" maxWidth="sm" footer={
    <div className="flex justify-end gap-2">
      <button type="button" className="btn-ghost" onClick={onClose} disabled={deleting}>Cancel</button>
      <button type="button" onClick={remove} disabled={check !== 'empty' || deleting}
        className="inline-flex items-center gap-2 rounded-lg bg-red-500 px-4 py-2 font-semibold text-white hover:bg-red-600 disabled:opacity-50">
        {deleting ? <RefreshCw aria-hidden size={16} className="animate-spin" /> : <Trash2 aria-hidden size={16} />}
        {deleting ? 'Deleting…' : 'Delete bucket'}
      </button>
    </div>
  }>
    <div className="space-y-3">
      <p className="flex items-center gap-2 break-all font-medium text-white">
        <AlertTriangle aria-hidden size={18} className="shrink-0 text-red-400" /> {bucket}
      </p>
      {check === 'checking' ? <p role="status" className="text-sm text-slate-300">Checking bucket contents…</p>
        : check === 'empty' ? <p className="text-sm text-slate-300">This bucket is empty. Deletion permanently removes the bucket and its configuration from Cloudflare.</p>
          : <div role="alert" className="space-y-2 text-sm text-amber-200">
            <p>{check === 'nonempty' ? 'Remove all objects and empty folders before deleting this bucket.' : check.error}</p>
            <button type="button" className="underline" onClick={() => { setCheck('checking'); setAttempt(count => count + 1); }}>Check again</button>
          </div>}
    </div>
  </Modal>;
}
