'use client';
import { requireActionSuccess, toast } from '@/lib/toast';

import { useCallback, useEffect, useMemo, useState, type DragEvent, type FormEvent } from 'react';
import { useParams, useRouter } from 'next/navigation';
import AppLayout from '@/components/layout/AppLayout';
import { Modal } from '@/components/ui/Modal';
import { createR2Folder, deleteR2Object, getR2BucketObjects, getR2BucketDomain, previewR2Object, getR2Bucket } from '@/lib/api';
import { R2Bucket, R2Object } from '@shared/types';
import { validR2FolderName } from '@shared/r2-objects';
import { ArrowLeft, Upload, Trash2, RefreshCw, File, AlertTriangle, Folder, FolderPlus, ChevronRight, Eye, Download, Copy, FileImage, FileText, Archive } from 'lucide-react';
import ManageInCloudflare, { useCloudflareAccountId } from '@/components/cloudflare/ManageInCloudflare';
import { bucketFolders, currentBucketFolder, folderBreadcrumbs, type BucketEntry } from './bucket-objects';
import { isBucketFileDrop, scanBucketDrop, type BucketUploadSelection } from './bucket-drop';
import BucketUpload from './bucket-upload';

export default function BucketDetailPage() {
  const accountId = useCloudflareAccountId();
  const params = useParams();
  const router = useRouter();
  const bucketName = decodeURIComponent(params.bucket as string);
  const [objects, setObjects] = useState<R2Object[]>([]);
  const [loading, setLoading] = useState(true);
  const [objectsError, setObjectsError] = useState(false);
  const [requestedFolder, setActiveFolder] = useState('');
  const [upload, setUpload] = useState<{ prefix: string; initialDrop?: Promise<BucketUploadSelection> }>();
  const [dragActive, setDragActive] = useState(false);
  const [createFolderModalOpen, setCreateFolderModalOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [itemToDelete, setItemToDelete] = useState<{ key: string; name: string; folder: boolean } | null>(null);
  const [domain, setDomain] = useState<string | null>(null);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [previewItem, setPreviewItem] = useState<{ key: string; name: string; contentType?: string } | null>(null);
  const [previewContent, setPreviewContent] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [bucket, setBucket] = useState<R2Bucket>({} as R2Bucket);
  const fetchObjects = useCallback(async () => {
    setLoading(true);
    setObjectsError(false);
    try {
      const res = await getR2BucketObjects(bucketName);
      requireActionSuccess(res.data, 'Could not load bucket objects.');
      setObjects(res.data.result ?? []);
    } catch {
      setObjectsError(true);
    } finally {
      setLoading(false);
    }
  }, [bucketName]);

  const fetchDomain = useCallback(async () => {
    try {
      const res = await getR2BucketDomain(bucketName);
      const result = res.data.result;
      if (result?.domain) {
        setDomain(result.domain);
      }
    } catch (error) {
      console.error('Failed to load bucket domain', error);
    }
  }, [bucketName]);

  const fetchBucket = useCallback(async () => {
    try {
      const res = await getR2Bucket(bucketName);
      if (res.data.result) {
        setBucket(res.data.result);
      }
    } catch (error) {
      console.error('Failed to fetch bucket data', error);
    }
  }, [bucketName]);

  useEffect(() => {
    if (!bucketName) return;
    fetchBucket();
    fetchObjects();
    fetchDomain();
  }, [bucketName, fetchObjects, fetchDomain, fetchBucket]);

  const folders = useMemo(() => bucketFolders(objects), [objects]);
  const currentFolder = currentBucketFolder(folders, requestedFolder);
  const activeFolder = currentFolder.key;
  const visibleEntries = [...currentFolder.entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    const nameA = a.kind === 'folder' ? a.name : a.object.name;
    const nameB = b.kind === 'folder' ? b.name : b.object.name;
    return nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
  });

  const confirmCreateFolder = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!validR2FolderName(newFolderName) || creatingFolder) return;
    setCreatingFolder(true);
    const key = `${activeFolder}${newFolderName}/`;

    try {
      const { data } = await createR2Folder(bucketName, key);
      requireActionSuccess(data, 'Could not create the folder.');
      if (data.result?.key !== key) throw new Error('CloudGate could not verify the saved folder.');
      toast.success('Folder created.');
      await fetchObjects();
      setCreateFolderModalOpen(false);
      setNewFolderName('');
    } catch (error) {
      toast.failure(error, 'Could not create the folder.');
    } finally {
      setCreatingFolder(false);
    }
  };

  const openDeleteModal = (item: { key: string; name: string; folder: boolean }) => {
    setItemToDelete(item);
    setDeleteModalOpen(true);
  };

  const confirmDelete = async () => {
    if (!itemToDelete) return;
    setDeletingKey(itemToDelete.key);
    try {
      const { data } = await deleteR2Object(bucketName, itemToDelete.key);
      requireActionSuccess(data, 'Could not delete the item.');
      toast.success(itemToDelete.folder ? 'Folder deleted.' : 'File deleted.');
      setDeleteModalOpen(false);
      setItemToDelete(null);
      await fetchObjects();
    } catch (error) {
      toast.failure(error, 'Could not delete the item.');
    } finally {
      setDeletingKey(null);
    }
  };

  const getIconForContentType = (contentType?: string) => {
    if (!contentType) return <File className="w-5 h-5 text-slate-400" />;
    if (contentType.startsWith('image/')) return <FileImage className="w-5 h-5 text-emerald-400" />;
    if (contentType.includes('text') || contentType.includes('json') || contentType.includes('javascript') || contentType.includes('xml')) return <FileText className="w-5 h-5 text-sky-400" />;
    if (contentType.includes('zip') || contentType.includes('gzip') || contentType.includes('tar')) return <Archive className="w-5 h-5 text-amber-400" />;
    return <File className="w-5 h-5 text-slate-400" />;
  };

  const getPreviewable = (contentType?: string) => {
    if (!contentType) return false;
    return contentType.startsWith('image/') || contentType.includes('text') || contentType.includes('json') || contentType.includes('javascript') || contentType.includes('xml') || contentType.includes('html');
  };

  const handlePreview = async (item: { key: string; name: string; contentType?: string }) => {
    setPreviewItem(item);
    setPreviewModalOpen(true);
    setPreviewLoading(true);
    setPreviewContent(null);

    try {
      const contentType = item.contentType || 'application/octet-stream';
      const response = await previewR2Object(bucketName, item.key);

      const fileBlob = new Blob([response.data], { type: contentType });

      if (contentType.startsWith('image/')) {
        const url = URL.createObjectURL(fileBlob);
        setPreviewContent(url);
      } else {
        const text = await fileBlob.text();
        setPreviewContent(text);
      }
    } catch (error) {
      toast.failure(error, 'Could not preview the file.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDownload = async (item: { key: string; name: string }) => {
    try {
      const response = await previewR2Object(bucketName, item.key);
      const blob = response.data;
      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = item.name;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => window.URL.revokeObjectURL(url), 1_000);
      toast.success('Download started.');
    } catch (error) {
      toast.failure(error, 'Could not download the file.');
    }
  };

  const handleCopyUrl = async (item: { key: string; name: string }) => {
    const keyPath = item.key.split('/').map((segment) => encodeURIComponent(segment)).join('/');
    const base = domain ? `https://${domain}` : `https://${bucketName}.r2.dev`;
    const url = `${base}/${keyPath}`;

    try {
      await navigator.clipboard.writeText(url);
      toast.success('File URL copied.');
    } catch (error) {
      toast.failure(error, 'Could not copy the file URL.');
    }
  };

  const publicUrl = useMemo(() => (domain ? `https://${domain}` : `https://${bucketName}.r2.dev`), [bucketName, domain]);
  const totalSizeBytes = useMemo(() => objects.reduce((sum, object) => sum + (object.size || 0), 0), [objects]);

  const formatBytes = (bytes: number) => {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unitIndex = 0;

    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }

    return `${value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
  };

  function openUpload() {
    setUpload({ prefix: activeFolder });
  }

  function dropOnFolder(event: DragEvent<HTMLDivElement>) {
    if (!isBucketFileDrop(event.dataTransfer)) return;
    event.preventDefault();
    setDragActive(false);
    if (!loading && !objectsError && !upload) {
      setUpload({ prefix: activeFolder, initialDrop: scanBucketDrop(event.dataTransfer) });
    }
  }

  const renderExplorerEntry = (entry: BucketEntry) => {
    if (entry.kind === 'folder') {
      return (
        <div key={`folder:${entry.key}`} className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/20 px-3 py-3 sm:gap-2 sm:px-4">
          <button
            aria-label={`Open folder ${entry.name}`}
            onClick={() => setActiveFolder(entry.key)}
            className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
          >
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <Folder aria-hidden className="w-5 h-5 shrink-0 text-[#f38020]" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-white">{entry.name}</p>
                <p className="text-xs text-slate-400">{entry.entries.length} item{entry.entries.length === 1 ? '' : 's'}</p>
              </div>
            </div>
            <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-slate-400" />
          </button>
          {entry.marker && entry.entries.length === 0 && <button type="button" aria-label={`Delete folder ${entry.name}`}
            onClick={() => openDeleteModal({ key: entry.key, name: entry.name, folder: true })}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-red-500/10 hover:text-red-400">
            <Trash2 aria-hidden className="h-4 w-4" />
          </button>}
        </div>
      );
    }

    const node = entry.object;
    return (
      <div key={`file:${node.key}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/20 px-3 py-3 sm:flex-nowrap sm:px-4">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          {getIconForContentType(node.contentType)}
          <div className="min-w-0">
            <p className="font-medium text-white truncate">{node.name}</p>
            <p className="text-xs text-slate-500 truncate">{new Date(node.last_modified).toLocaleDateString()}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs text-slate-400">{formatBytes(node.size)}</span>
          <button aria-label={`Preview ${node.name}`} onClick={() => handlePreview(node)} disabled={!getPreviewable(node.contentType)} className="rounded-lg border border-white/10 bg-black/20 p-2 text-slate-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-40">
            <Eye className="w-4 h-4" />
          </button>
          <button aria-label={`Download ${node.name}`} onClick={() => handleDownload(node)} className="rounded-lg border border-white/10 bg-black/20 p-2 text-slate-400 hover:text-white">
            <Download className="w-4 h-4" />
          </button>
          {domain &&
            <button aria-label={`Copy URL for ${node.name}`} onClick={() => handleCopyUrl(node)} className="rounded-lg border border-white/10 bg-black/20 p-2 text-slate-400 hover:text-white">
              <Copy className="w-4 h-4" />
            </button>
          }
          <button aria-label={`Delete file ${node.name}`} onClick={() => openDeleteModal({ key: node.key, name: node.name, folder: false })} className="text-slate-500 hover:text-red-400 p-2 rounded-lg hover:bg-red-500/10 transition-all">
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <AppLayout compactNavigation>
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <button onClick={() => router.push('/buckets')} className="rounded-lg border border-white/10 bg-black/20 p-2 text-slate-300 hover:text-white">
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div>
              <h1 className="text-2xl font-bold text-white">{bucketName}</h1>
              <p className="text-slate-400 text-sm mt-1">Browse objects in this bucket and upload files with nested paths.</p>
            </div>
          </div>
          {
            accountId &&
            <div className="flex flex-col gap-2 md:items-end">
              <ManageInCloudflare accountId={accountId} target={{ kind: 'bucket', id: bucketName }} />

              {/* <a href={`https://dash.cloudflare.com/${accountId}/r2/default/buckets/${bucketName}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 text-sm text-[#f38020] hover:text-[#ff9a3c]">
                <HardDrive className="w-4 h-4" /> View more details <ExternalLink className="w-3.5 h-3.5" />
              </a> */}
            </div>
          }
        </div>

        <div className="glass-panel p-4 border border-white/10">
          <div className="grid gap-4 md:grid-cols-4">
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <p className="text-[11px] uppercase tracking-[0.2em] text-slate-500">Created</p>
              <p className="mt-1 text-sm text-white">{bucket.creation_date ? new Date(bucket.creation_date).toLocaleString('en-in',{dateStyle: 'medium', timeStyle: 'short', hour12: false}) : '—'}</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <p className="text-[11px] uppercase tracking-[0.2em] text-slate-500">Storage class</p>
              <p className="mt-1 text-sm text-white">{bucket.storage_class || 'Standard'}</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <p className="text-[11px] uppercase tracking-[0.2em] text-slate-500">Total size</p>
              <p className="mt-1 text-sm text-white">{formatBytes(totalSizeBytes)}</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <p className="text-[11px] uppercase tracking-[0.2em] text-slate-500">Public URL</p>
              <p className="mt-1 text-sm text-white">{publicUrl || 'No domain configured'}</p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 glass-panel p-4">
          <nav aria-label="Bucket folders" className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-slate-300">
            {activeFolder ? <button type="button" onClick={() => setActiveFolder('')} className="text-orange-300 hover:underline">Root</button>
              : <span aria-current="page" className="text-white">Root</span>}
            {folderBreadcrumbs(activeFolder).map(folder => <span key={folder.key} className="flex min-w-0 items-center gap-2">
              <span aria-hidden>/</span>
              {folder.key === activeFolder ? <span aria-current="page" className="break-all text-white">{folder.name}</span>
                : <button type="button" onClick={() => setActiveFolder(folder.key)} className="break-all text-orange-300 hover:underline">{folder.name}</button>}
            </span>)}
          </nav>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={openUpload} disabled={loading || objectsError}
              className="btn-orange inline-flex items-center gap-2 text-sm disabled:opacity-50">
              <Upload aria-hidden size={16} /> Upload
            </button>
            <button type="button" onClick={() => { setNewFolderName(''); setCreateFolderModalOpen(true); }}
              disabled={loading || objectsError} className="btn-ghost inline-flex items-center gap-2 text-sm disabled:opacity-50">
              <FolderPlus aria-hidden size={16} /> Add folder
            </button>
          </div>
        </div>

        <div role="region" aria-label="Bucket contents"
          onDragOver={event => {
            if (!isBucketFileDrop(event.dataTransfer)) return;
            event.preventDefault();
            setDragActive(!loading && !objectsError);
          }}
          onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragActive(false);
          }}
          onDrop={dropOnFolder}
          className={`min-h-48 space-y-2 rounded-xl border p-2 transition-colors sm:p-3 ${dragActive ? 'border-orange-400 bg-orange-400/10' : 'border-transparent'}`}>
          {loading ? <div role="status" className="flex h-44 items-center justify-center">
            <RefreshCw aria-label="Loading bucket contents" className="size-7 animate-spin text-orange-400" />
          </div> : objectsError ? <div role="alert" className="glass-panel px-4 py-6 text-sm text-amber-200">
            CloudGate could not load the bucket contents.{' '}
            <button type="button" onClick={fetchObjects} className="underline">Try again</button>
          </div> : <>
            <button type="button" onClick={openUpload}
              className={`flex w-full items-center justify-center gap-3 rounded-xl border border-dashed px-4 py-4 text-center text-sm text-slate-300 hover:text-white ${dragActive ? 'border-orange-400/60' : 'border-white/15'}`}>
              <Upload aria-hidden className="size-4 shrink-0 text-orange-400" />
              {dragActive ? 'Drop to review the upload' : 'Drop files or folders here, or browse your device'}
            </button>
            {visibleEntries.length === 0 ? <p className="py-9 text-center text-sm text-slate-400">This folder is empty.</p>
              : visibleEntries.map(renderExplorerEntry)}
          </>}
        </div>
      </div>

      {upload && <BucketUpload bucket={bucketName} prefix={upload.prefix} initialDrop={upload.initialDrop}
        onClose={() => setUpload(undefined)} onChanged={fetchObjects} />}

      <Modal
        isOpen={createFolderModalOpen}
        onClose={() => { if (!creatingFolder) setCreateFolderModalOpen(false); }}
        title="Create folder"
        maxWidth="sm"
        footer={<div className="flex justify-end gap-2">
          <button type="button" onClick={() => setCreateFolderModalOpen(false)} disabled={creatingFolder} className="btn-ghost">Cancel</button>
          <button type="submit" form="create-r2-folder" disabled={!validR2FolderName(newFolderName) || creatingFolder}
            className="btn-orange inline-flex items-center gap-2 disabled:opacity-50">
            {creatingFolder && <RefreshCw aria-hidden className="size-4 animate-spin" />} Create folder
          </button>
        </div>}
      >
        <form id="create-r2-folder" onSubmit={confirmCreateFolder} className="space-y-3">
          <p className="break-all text-sm text-slate-300">Destination <span className="font-semibold text-white">{activeFolder || 'Bucket root'}</span></p>
          <label className="grid gap-1.5 text-sm text-white">
            Folder name
            <input value={newFolderName} onChange={event => setNewFolderName(event.target.value)} disabled={creatingFolder}
              className="input-dark min-w-0" />
          </label>
          {newFolderName && !validR2FolderName(newFolderName) &&
            <p className="text-xs text-amber-200">Enter a folder name without slashes or dot-only names.</p>}
        </form>
      </Modal>

      {/* Preview Modal */}
      <Modal
        isOpen={previewModalOpen}
        onClose={() => setPreviewModalOpen(false)}
        title={previewItem?.name || 'Preview'}
        maxWidth="xl"
      >
        <div className="max-h-[70vh] overflow-auto">
          {previewLoading ? (
            <div className="flex items-center justify-center py-8">
              <div className="w-10 h-10 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
            </div>
          ) : previewContent && previewItem?.contentType?.startsWith('image/') ? (
            <img src={previewContent} className="max-h-[60vh] w-full rounded-lg object-contain" alt={previewItem.name} />
          ) : previewContent ? (
            <pre className="whitespace-pre-wrap wrap-break-word text-sm text-slate-300">{previewContent}</pre>
          ) : (
            <p className="text-slate-400">This file cannot be previewed in the browser.</p>
          )}
        </div>
      </Modal>

      {/* Delete Modal */}
      <Modal
        isOpen={deleteModalOpen}
        onClose={() => !deletingKey && setDeleteModalOpen(false)}
        title={itemToDelete?.folder ? 'Delete folder' : 'Delete file'}
        maxWidth="sm"
        footer={(
          <div className="flex gap-3 justify-end">
            <button onClick={() => setDeleteModalOpen(false)} disabled={!!deletingKey} className="btn-ghost">Cancel</button>
            <button onClick={confirmDelete} disabled={!!deletingKey} className="px-6 py-2.5 rounded-lg bg-red-500 hover:bg-red-600 text-white font-semibold flex items-center gap-2 transition-all shadow-[0_4px_14px_rgba(239,68,68,0.35)]">
              {deletingKey ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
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
            <p className="text-white font-semibold text-lg">{itemToDelete?.folder ? 'Delete this empty folder?' : 'Delete this file?'}</p>
            <p className="mt-1 break-all text-sm text-slate-400">{itemToDelete?.key}</p>
          </div>
        </div>
      </Modal>
    </AppLayout>
  );
}
