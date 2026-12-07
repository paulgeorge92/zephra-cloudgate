'use client';

import { useEffect, useRef, useState, type DragEvent } from 'react';
import { isAxiosError } from 'axios';
import { Check, File, Folder, RefreshCw, Upload, X } from 'lucide-react';
import { R2_MAX_UPLOAD_BYTES } from '@shared/r2-objects';
import { createR2Folder, createR2Object } from '@/lib/api';
import { requireActionSuccess, toast } from '@/lib/toast';
import { Modal } from '@/components/ui/Modal';
import { isBucketFileDrop, pickedBucketFiles, scanBucketDrop, type BucketUploadItem, type BucketUploadSelection } from './bucket-drop';

type UploadItem = BucketUploadItem & { state?: 'saved' | 'failed'; error?: string };

function uploadError(error: unknown) {
  const message: unknown = isAxiosError(error) ? error.response?.data?.message : error instanceof Error ? error.message : undefined;
  return typeof message === 'string' && message ? message : 'Could not upload this item.';
}

export default function BucketUpload({ bucket, prefix, initialDrop, onClose, onChanged }: {
  bucket: string;
  prefix: string;
  initialDrop?: Promise<BucketUploadSelection>;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [rows, setRows] = useState<UploadItem[]>([]);
  const [selectionError, setSelectionError] = useState<string>();
  const [scanning, setScanning] = useState(!!initialDrop);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!initialDrop) return;
    let active = true;
    void initialDrop.then(selection => {
      if (!active) return;
      const { items, error } = mergeItems([], selection);
      setRows(items);
      setSelectionError(error);
      setScanning(false);
    });
    return () => { active = false; };
  }, [initialDrop]);

  const pending = rows.filter(row => row.state !== 'saved');
  const hasFailure = pending.some(row => row.state === 'failed');

  function stage(selection: BucketUploadSelection) {
    const { items, error } = mergeItems(rows, selection);
    setRows(items);
    setSelectionError(error);
  }

  async function drop(event: DragEvent<HTMLDivElement>) {
    if (!isBucketFileDrop(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
    if (uploading || scanning) return;
    setScanning(true);
    try { stage(await scanBucketDrop(event.dataTransfer)); }
    finally { setScanning(false); }
  }

  async function upload() {
    if (uploading || scanning || !pending.length) return;
    setUploading(true);
    let failed = 0;
    for (const row of pending) {
      let result: UploadItem;
      try {
        if (row.file && row.file.size > R2_MAX_UPLOAD_BYTES) throw new Error('Files must be 300 MB or smaller.');
        const key = prefix + row.path;
        const { data } = row.file ? await createR2Object(bucket, key, row.file) : await createR2Folder(bucket, key);
        requireActionSuccess(data, 'Could not upload this item.');
        if (data.result?.key !== key) throw new Error('CloudGate could not verify the saved item.');
        result = { ...row, state: 'saved', error: undefined };
      } catch (error) {
        failed += 1;
        result = { ...row, state: 'failed', error: uploadError(error) };
      }
      setRows(current => current.map(item => item.path === result.path ? result : item));
    }
    await onChanged();
    setUploading(false);
    if (failed) {
      toast.error(`${pending.length - failed} uploaded. ${failed} failed. Check the items below.`);
    } else {
      toast.success(pending.length === 1 ? 'Item uploaded.' : `${pending.length} items uploaded.`);
      onClose();
    }
  }

  return <Modal isOpen onClose={() => { if (!uploading) onClose(); }} title="Upload files and folders" maxWidth="lg"
    footer={<div className="flex flex-wrap justify-end gap-2">
      <button type="button" className="btn-ghost" onClick={onClose} disabled={uploading}>{hasFailure ? 'Close' : 'Cancel'}</button>
      <button type="button" className="btn-orange inline-flex items-center gap-2 disabled:opacity-50"
        onClick={upload} disabled={!pending.length || uploading || scanning}>
        {uploading ? <RefreshCw aria-hidden size={16} className="animate-spin" /> : <Upload aria-hidden size={16} />}
        {uploading ? 'Uploading…' : hasFailure ? 'Retry remaining' : `Upload${pending.length ? ` ${pending.length}` : ''}`}
      </button>
    </div>}>
    <div className="space-y-3">
      <p className="break-all text-sm text-slate-300">Destination <span className="font-semibold text-white">{prefix || 'Bucket root'}</span></p>
      <div onDragOver={event => {
        if (!isBucketFileDrop(event.dataTransfer)) return;
        event.preventDefault();
        setDragging(true);
      }} onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }} onDrop={drop}
        className={`rounded-xl border-2 border-dashed px-4 py-5 text-center ${dragging ? 'border-orange-400 bg-orange-400/10' : 'border-white/15 bg-black/20'}`}>
        <p className="text-sm font-medium text-white">Drop files or folders here</p>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <button type="button" className="btn-ghost text-sm" onClick={() => fileInput.current?.click()} disabled={uploading || scanning}>Choose files</button>
          <button type="button" className="btn-ghost text-sm" onClick={() => folderInput.current?.click()} disabled={uploading || scanning}>Choose a folder</button>
        </div>
        <input ref={fileInput} aria-label="Choose files to upload" type="file" multiple hidden onChange={event => {
          if (event.target.files?.length) stage({ items: pickedBucketFiles(event.target.files) });
          event.target.value = '';
        }} />
        <input ref={input => {
          folderInput.current = input;
          input?.setAttribute('webkitdirectory', '');
        }} aria-label="Choose a folder to upload" type="file" multiple hidden onChange={event => {
          if (event.target.files?.length) stage({ items: pickedBucketFiles(event.target.files) });
          event.target.value = '';
        }} />
        <p className="mt-3 text-xs text-slate-400">Up to 300 MB per file</p>
      </div>
      {scanning && <p role="status" className="text-sm text-slate-400">Reading files and folders…</p>}
      {selectionError && <p role="alert" className="text-sm text-amber-200">{selectionError}</p>}
      {rows.length > 0 && <ul aria-label="Upload items" className="max-h-[35vh] space-y-1 overflow-y-auto rounded-lg border border-white/10 p-2">
        {rows.map(row => <li key={row.path} className="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm">
          {row.file ? <File aria-hidden size={15} className="mt-0.5 shrink-0 text-slate-400" />
            : <Folder aria-hidden size={15} className="mt-0.5 shrink-0 text-orange-400" />}
          <div className="min-w-0 flex-1">
            <p className="break-all text-slate-200">{row.path}</p>
            {row.error && <p className="mt-0.5 break-words text-xs text-rose-300">{row.error}</p>}
          </div>
          {row.state === 'saved' ? <span className="inline-flex items-center gap-1 text-xs text-emerald-300"><Check aria-hidden size={14} /> Uploaded</span>
            : <button type="button" className="rounded p-1 text-slate-400 hover:text-white" aria-label={`Remove ${row.path}`} disabled={uploading || scanning}
              onClick={() => setRows(current => current.filter(item => item.path !== row.path))}><X aria-hidden size={15} /></button>}
        </li>)}
      </ul>}
    </div>
  </Modal>;
}

function mergeItems(rows: UploadItem[], selection: BucketUploadSelection) {
  const items = new Map(rows.map(row => [row.path, row]));
  let error = selection.error;
  for (const item of selection.items) {
    const name = item.path.endsWith('/') ? item.path.slice(0, -1) : item.path;
    if (items.has(name) || items.has(name + '/')) {
      error ??= `An item named "${name}" is already selected.`;
      continue;
    }
    items.set(item.path, item);
  }
  return { items: [...items.values()], error };
}
