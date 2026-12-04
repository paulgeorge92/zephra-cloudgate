'use client';

import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { toast } from '@/lib/toast';
import { Modal } from '@/components/ui/Modal';
import { deleteApplication, previewApplicationDeletion } from '@/lib/api';
import type { Application, ApplicationCleanupItem, ApplicationDeletionPreview } from '@shared/types';

const kindLabel: Record<ApplicationCleanupItem['kind'], string> = {
  dns: 'DNS', ingress: 'Ingress', access: 'Access app', policy: 'Access policy',
  'private-ip': 'Private IP route', 'private-hostname': 'Private hostname route', tunnel: 'Tunnel',
};

function details(error: unknown, fallback: string) {
  return isAxiosError<{ message?: string }>(error) ? error.response?.data?.message ?? fallback : fallback;
}

function CleanupList({ title, items }: { title: string; items: ApplicationCleanupItem[] }) {
  if (!items.length) return null;
  return <section>
    <h3 className="mb-2 text-sm font-semibold text-white">{title}</h3>
    <ul className="space-y-2">{items.map((item, index) => <li key={item.kind + ':' + item.id + ':' + index}
      className="rounded-lg border border-white/10 p-2.5 text-sm">
      <span className="mr-2 text-slate-400">{kindLabel[item.kind]}</span>
      <span className="break-all text-white">{item.name}</span>
      {item.reason && <p className="mt-1 text-xs text-slate-400">{item.reason}</p>}
    </li>)}</ul>
  </section>;
}

export default function DeleteApplicationModal({ app, onClose, onDeleted }: {
  app: Application; onClose: () => void; onDeleted: () => void;
}) {
  const [dedicated, setDedicated] = useState(false);
  const [preview, setPreview] = useState<ApplicationDeletionPreview>();
  const [reviewing, setReviewing] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    previewApplicationDeletion(app.id, dedicated).then(({ data }) => {
      if (!data.success || !data.result) throw new Error();
      if (active) setPreview(data.result);
    }).catch(error => { if (active) setError(details(error, 'Could not review application cleanup.')); })
      .finally(() => { if (active) setReviewing(false); });
    return () => { active = false; };
  }, [app.id, dedicated, attempt]);

  function refresh() {
    setPreview(undefined);
    setReviewing(true);
    setAttempt(count => count + 1);
  }

  async function confirm() {
    if (!preview || deleting || reviewing) return;
    setDeleting(true);
    setError('');
    try {
      const { data } = await deleteApplication(app.id, {
        confirmation: preview.confirmation, deleteDedicatedTunnel: dedicated,
      });
      if (!data.success || data.result?.id !== app.id) throw new Error();
      toast.success('Application deleted.');
      onDeleted();
    } catch (error) {
      toast.failure(error, 'Could not confirm application deletion.');
      refresh();
    } finally { setDeleting(false); }
  }

  return <Modal isOpen title={app.deletionPending ? 'Resume Application Cleanup' : 'Delete Application'} maxWidth="xl"
    onClose={() => { if (!deleting) onClose(); }}
    footer={<div className="flex justify-end gap-3">
      <button type="button" className="btn-ghost" disabled={deleting} onClick={onClose}>Cancel</button>
      <button type="button" className="rounded-lg bg-red-600 px-4 py-2 font-semibold text-white disabled:opacity-50"
        onClick={() => void confirm()} disabled={deleting || reviewing || !preview}>
        {deleting ? 'Cleaning up…' : 'Delete application'}
      </button>
    </div>}>
    <div className="max-h-[60vh] space-y-4 overflow-y-auto">
      <p className="text-sm text-slate-300">Review cleanup for <strong className="break-all text-white">{app.name}</strong>.</p>
      {(app.tunnelIds?.length || app.tunnelId) && <label className="flex items-start gap-2 text-sm text-slate-200">
        <input type="checkbox" checked={dedicated} disabled={deleting} onChange={event => {
          setDedicated(event.target.checked);
          setError('');
          setPreview(undefined);
          setReviewing(true);
        }} />
        This tunnel is dedicated to this application. Delete it if Cloudflare confirms it is unused.
      </label>}
      {reviewing && <p role="status" className="text-sm text-slate-400">Checking Cloudflare resources and ownership…</p>}
      {error && <p role="alert" className="rounded-lg border border-red-400/30 p-3 text-sm text-red-300">{error}</p>}
      {!reviewing && !preview && <button type="button" className="btn-ghost" onClick={() => { setError(''); refresh(); }}>Retry preview</button>}
      {preview && <>
        <CleanupList title="Already cleaned up" items={preview.completed} />
        <CleanupList title="Delete from Cloudflare" items={preview.remove} />
        <CleanupList title="Keep in Cloudflare" items={preview.keep} />
        {!preview.remove.length && <p className="text-sm text-slate-300">This confirmation removes the CloudGate record.</p>}
      </>}
    </div>
  </Modal>;
}
