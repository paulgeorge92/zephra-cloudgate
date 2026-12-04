'use client';
import { requireActionSuccess, toast } from '@/lib/toast';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/layout/AppLayout';
import { Modal } from '@/components/ui/Modal';
import { createR2Bucket, deleteR2Bucket, getR2Buckets } from '@/lib/api';
import { R2Bucket } from '@shared/types';
import { Plus, HardDrive, RefreshCw, Trash2, AlertTriangle, Database } from 'lucide-react';

export default function BucketsPage() {
  const router = useRouter();
  const [buckets, setBuckets] = useState<R2Bucket[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [bucketName, setBucketName] = useState('');
  const [creating, setCreating] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [bucketToDelete, setBucketToDelete] = useState<R2Bucket | null>(null);
  const [deleting, setDeleting] = useState(false);

  const fetchBuckets = async () => {
    setLoading(true);
    try {
      const res = await getR2Buckets();
      setBuckets(res.data.result || []);
    } catch (error) {
      console.error('Failed to load R2 buckets', error);
      setBuckets([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchBuckets();
  }, []);

  const handleCreateBucket = async () => {
    const name = bucketName.trim();
    if (!name) return;

    setCreating(true);
    try {
      const { data } = await createR2Bucket(name);
      requireActionSuccess(data, 'Could not create the bucket.');
      toast.success('Bucket created.');
      setBucketName('');
      setShowCreateModal(false);
      fetchBuckets();
    } catch (error) {
      toast.failure(error, 'Could not create the bucket.');
    } finally {
      setCreating(false);
    }
  };

  const openDeleteModal = (bucket: R2Bucket) => {
    setBucketToDelete(bucket);
    setDeleteModalOpen(true);
  };

  const confirmDelete = async () => {
    if (!bucketToDelete) return;

    setDeleting(true);
    try {
      const { data } = await deleteR2Bucket(bucketToDelete.name);
      requireActionSuccess(data, 'Could not delete the bucket.');
      toast.success('Bucket deleted.');
      setDeleteModalOpen(false);
      setBucketToDelete(null);
      fetchBuckets();
    } catch (error) {
      toast.failure(error, 'Could not delete the bucket.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AppLayout>
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-white">R2 Buckets</h1>
            <p className="text-slate-400 text-sm mt-1">Create, browse, and manage your Cloudflare R2 buckets.</p>
          </div>
          <button onClick={() => setShowCreateModal(true)} className="btn-orange inline-flex items-center gap-2">
            <Plus className="w-4 h-4" /> Create Bucket
          </button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center h-64 w-full">
            <div className="w-10 h-10 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
          </div>
        ) : buckets.length === 0 ? (
          <div className="glass-panel p-16 text-center w-full">
            <Database className="w-16 h-16 text-slate-600 mx-auto mb-4" />
            <h3 className="text-lg font-semibold text-white mb-2">No buckets yet</h3>
            <p className="text-slate-500 text-sm mb-6">Create your first bucket to start uploading content to Cloudflare R2.</p>
            <button onClick={() => setShowCreateModal(true)} className="btn-orange inline-flex items-center gap-2">
              <Plus className="w-4 h-4" /> Create First Bucket
            </button>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {buckets.map((bucket) => (
              <div key={bucket.name} className="glass-panel p-5 border border-white/10 hover:border-[#f38020]/30 transition-all">
                <div className="flex items-start justify-between gap-3">
                  <button onClick={() => router.push(`/buckets/${encodeURIComponent(bucket.name)}`)} className="flex-1 text-left">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-xl bg-[#f38020]/10 border border-[#f38020]/20 flex items-center justify-center">
                        <HardDrive className="w-5 h-5 text-[#f38020]" />
                      </div>
                      <div>
                        <h3 className="font-semibold text-white truncate">{bucket.name}</h3>
                        <p className="text-sm text-slate-400">{bucket.storage_class || 'Standard'} storage</p>
                      </div>
                    </div>
                  </button>
                  <button
                    onClick={() => openDeleteModal(bucket)}
                    className="text-slate-500 hover:text-red-400 p-2 rounded-lg hover:bg-red-500/10 transition-all"
                    aria-label={`Delete ${bucket.name}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <div className="mt-4 flex items-center justify-between text-sm text-slate-400">
                  <span>Created {bucket.creation_date ? new Date(bucket.creation_date).toLocaleDateString() : 'Recently'}</span>
                  <span className="text-slate-500">Open bucket</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <Modal
        isOpen={showCreateModal}
        onClose={() => !creating && setShowCreateModal(false)}
        title="Create Bucket"
        maxWidth="md"
        footer={(
          <div className="flex justify-end gap-3">
            <button onClick={() => setShowCreateModal(false)} disabled={creating} className="btn-ghost">Cancel</button>
            <button onClick={handleCreateBucket} disabled={creating} className="btn-orange inline-flex items-center gap-2">
              {creating ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Create
            </button>
          </div>
        )}
      >
        <div className="space-y-4">
          <div>
            <label className="text-sm text-slate-300">Bucket name</label>
            <input
              value={bucketName}
              onChange={(event) => setBucketName(event.target.value)}
              placeholder="my-assets"
              className="mt-2 w-full rounded-lg border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white outline-none focus:border-[#f38020]"
            />
          </div>
          <p className="text-sm text-slate-400">Bucket names must be unique and use lowercase letters, numbers, and dashes.</p>
        </div>
      </Modal>

      <Modal
        isOpen={deleteModalOpen}
        onClose={() => !deleting && setDeleteModalOpen(false)}
        title="Delete Bucket"
        maxWidth="sm"
        footer={(
          <div className="flex gap-3 justify-end">
            <button onClick={() => setDeleteModalOpen(false)} disabled={deleting} className="btn-ghost">Cancel</button>
            <button onClick={confirmDelete} disabled={deleting} className="px-6 py-2.5 rounded-lg bg-red-500 hover:bg-red-600 text-white font-semibold flex items-center gap-2 transition-all shadow-[0_4px_14px_rgba(239,68,68,0.35)]">
              {deleting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              Delete
            </button>
          </div>
        )}
      >
        <div className="flex flex-col items-center text-center space-y-4">
          <div className="w-16 h-16 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center">
            <AlertTriangle className="w-8 h-8 text-red-500" />
          </div>
          <div>
            <p className="text-white font-semibold text-lg">Delete this bucket?</p>
            <p className="text-slate-400 text-sm mt-1">This will remove the bucket from Cloudflare R2. The objects inside it will also be inaccessible.</p>
          </div>
        </div>
      </Modal>
    </AppLayout>
  );
}
