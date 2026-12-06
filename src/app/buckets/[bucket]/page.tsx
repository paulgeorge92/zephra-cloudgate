'use client';
import { requireActionSuccess, toast } from '@/lib/toast';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import AppLayout from '@/components/layout/AppLayout';
import { Modal } from '@/components/ui/Modal';
import { createR2Object, deleteR2Object, getR2BucketObjects, getR2BucketDomain, previewR2Object, getR2Bucket } from '@/lib/api';
import { R2Bucket, R2Object } from '@shared/types';
import { ArrowLeft, Upload, Trash2, RefreshCw, File, AlertTriangle, Folder, ChevronRight, Eye, Download, Copy, FileImage, FileText, Archive } from 'lucide-react';
import ManageInCloudflare, { useCloudflareAccountId } from '@/components/cloudflare/ManageInCloudflare';
interface TreeNode {
  name: string;
  key: string;
  isFolder: boolean;
  children: TreeNode[];
  size: number;
  contentType: string;
  last_modified: string;
}

export default function BucketDetailPage() {
  const accountId = useCloudflareAccountId();
  const params = useParams();
  const router = useRouter();
  const bucketName = decodeURIComponent(params.bucket as string);
  const [objects, setObjects] = useState<R2Object[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<FileList | null>(null);
  const [activeFolder, setActiveFolder] = useState('');
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [createFolderModalOpen, setCreateFolderModalOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [itemToDelete, setItemToDelete] = useState<{ key: string; name: string } | null>(null);
  const [domain, setDomain] = useState<string | null>(null);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [previewItem, setPreviewItem] = useState<{ key: string; name: string; contentType?: string } | null>(null);
  const [previewContent, setPreviewContent] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [bucket, setBucket] = useState<R2Bucket>({} as R2Bucket);
  const fetchObjects = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getR2BucketObjects(bucketName);
      setObjects(res.data.result || []);
    } catch (error) {
      console.error('Failed to load bucket objects', error);
      setObjects([]);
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

  const tree = useMemo(() => {
    const root: TreeNode = { name: bucketName, key: '', isFolder: true, children: [], last_modified: bucket.creation_date, size: 0, contentType: '' };

    for (const object of objects) {
      const parts = object.key.split('/').filter(Boolean);
      let current = root;
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        const isLast = index === parts.length - 1;
        const childKey = parts.slice(0, index + 1).join('/');
        let child = current.children.find((entry) => entry.name === part && entry.key === childKey);
        if (!child) {
          child = {
            name: part,
            key: childKey,
            isFolder: !isLast || object.key.endsWith('/'),
            children: [],
            size: object.size,
            contentType: object.contentType,
            last_modified: object.last_modified,
          };
          current.children.push(child);
        }
        if (isLast) {
          child.size = object.size;
          child.contentType = object.contentType;
          child.last_modified = object.last_modified;
          child.isFolder = object.contentType === 'application/octet-stream';
        }
        current = child;
      }
    }

    return root;
  }, [objects, bucketName, bucket]);

  const buildObjectKey = (file: File, basePath: string) => {
    const extension = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.')) : '';
    const fileName = file.name.includes('.') ? file.name.slice(0, file.name.lastIndexOf('.')) : file.name;
    const folderPath = basePath.trim().replace(/^\/+|\/+$/g, '');
    const parts = [folderPath, `${fileName}${extension}`].filter(Boolean);
    return parts.join('/');
  };

  const handleUpload = async () => {
    if (!selectedFiles?.length) return;

    setUploading(true);
    try {
      for (const file of Array.from(selectedFiles)) {
        const key = buildObjectKey(file, activeFolder);
        const arrayBuffer = await file.arrayBuffer();
        const { data } = await createR2Object(bucketName, key, new Uint8Array(arrayBuffer));
        requireActionSuccess(data, 'Could not upload all selected files.');
      }
      toast.success(selectedFiles.length === 1 ? 'File uploaded.' : 'Files uploaded.');
      setSelectedFiles(null);
      setUploadModalOpen(false);
      await fetchObjects();
    } catch (error) {
      toast.failure(error, 'Could not upload all selected files.');
    } finally {
      setUploading(false);
    }
  };

  const confirmCreateFolder = async () => {
    const folderName = newFolderName?.trim();
    if (!folderName) return;
    setCreatingFolder(true);
    const sanitizedName = folderName.replace(/^\/+|\/+$/g, '').replace(/\//g, '-');
    const folderPath = activeFolder.trim().replace(/^\/+|\/+$/g, '');
    const key = folderPath ? `${folderPath}/${sanitizedName}/` : `${sanitizedName}/`;

    try {
      const { data } = await createR2Object(bucketName, key, new Uint8Array(), 'application/octet-stream');
      requireActionSuccess(data, 'Could not create the folder.');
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

  const openDeleteModal = (item: { key: string; name: string }) => {
    setItemToDelete(item);
    setDeleteModalOpen(true);
  };

  const confirmDelete = async () => {
    if (!itemToDelete) return;
    setDeletingKey(itemToDelete.key);
    try {
      const { data } = await deleteR2Object(bucketName, itemToDelete.key);
      requireActionSuccess(data, 'Could not delete the item.');
      toast.success('Item deleted.');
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
      const response = await previewR2Object(bucketName, item.key, contentType);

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

  const handleDownload = async (item: { key: string; name: string; contentType?: string }) => {
    try {
      const contentType = item.contentType || 'application/octet-stream';
      const response = await previewR2Object(bucketName, item.key, contentType);
      const blob = response.data;
      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = item.name;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.URL.revokeObjectURL(url);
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

  const getNodeByKey = useCallback((node: TreeNode, targetKey: string): TreeNode | null => {
    if (node.key === targetKey) return node;
    for (const child of node.children) {
      const found = getNodeByKey(child, targetKey);
      if (found) return found;
    }
    return null;
  }, []);

  const currentFolderNode = useMemo(() => {
    if (!activeFolder) return tree;
    return getNodeByKey(tree, activeFolder) || tree;
  }, [activeFolder, tree, getNodeByKey]);

  const visibleEntries = useMemo(() => {
    const children = currentFolderNode.children || [];
    return [...children].sort((a, b) => {
      if (a.isFolder && !b.isFolder) return -1;
      if (!a.isFolder && b.isFolder) return 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
  }, [currentFolderNode]);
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

  const renderExplorerEntry = (node: TreeNode) => {
    if (node.isFolder) {
      return (
        <div key={node.key} className="rounded-lg border border-white/10 bg-black/20 px-4 py-3">
          <button
            onClick={() => {
              setActiveFolder(node.key);
            }}
            className="flex w-full items-center justify-between gap-3 text-left"
          >
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <Folder className="w-5 h-5 text-[#f38020]" />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-white truncate">{node.name}</p>
                <p className="text-xs text-slate-500">{node.children.length} item{node.children.length === 1 ? '' : 's'}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-500">Folder</span>
              <ChevronRight className="w-4 h-4 text-slate-400" />
            </div>
          </button>
        </div>
      );
    }

    return (
      <div key={node.key} className="rounded-lg border border-white/10 bg-black/20 px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          {getIconForContentType(node.contentType)}
          <div className="min-w-0">
            <p className="font-medium text-white truncate">{node.name}</p>
            <p className="text-xs text-slate-500 truncate">{new Date(node.last_modified).toLocaleDateString()}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs text-slate-500">{node.size ? `${(node.size / 1024).toFixed(1)} KB` : '-'}</span>
          <button onClick={() => handlePreview({ key: node.key, name: node.name, contentType: node.contentType })} disabled={!getPreviewable(node.contentType)} className="rounded-lg border border-white/10 bg-black/20 p-2 text-slate-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-40">
            <Eye className="w-4 h-4" />
          </button>
          <button onClick={() => handleDownload({ key: node.key, name: node.name, contentType: node.contentType })} className="rounded-lg border border-white/10 bg-black/20 p-2 text-slate-400 hover:text-white">
            <Download className="w-4 h-4" />
          </button>
          {domain &&
            <button onClick={() => handleCopyUrl({ key: node.key, name: node.name })} className="rounded-lg border border-white/10 bg-black/20 p-2 text-slate-400 hover:text-white">
              <Copy className="w-4 h-4" />
            </button>
          }
          <button onClick={() => openDeleteModal({ key: node.key, name: node.name })} className="text-slate-500 hover:text-red-400 p-2 rounded-lg hover:bg-red-500/10 transition-all">
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <AppLayout>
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
          {activeFolder ? (
            <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm text-slate-300">
              <button onClick={() => setActiveFolder('')} className="text-[#f38020] hover:text-[#ff9a3c]">Root</button>
              {activeFolder.split('/').filter(Boolean).map((segment, index, segments) => {
                const path = segments.slice(0, index + 1).join('/');
                const isLast = index === segments.length - 1;
                return (
                  <div key={path} className="flex items-center gap-2">
                    <span>/</span>
                    {isLast ? (
                      <span className="text-white">{segment}</span>
                    ) : (
                      <button onClick={() => setActiveFolder(path)} className="text-[#f38020] hover:text-[#ff9a3c]">{segment}</button>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center gap-2 px-3 py-2 text-sm text-slate-300">
              <span className="text-white">Root</span>
            </div>
          )}

          <div className="">
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <button onClick={() => setUploadModalOpen(true)} className="btn-orange inline-flex items-center gap-2">
                  <Upload className="w-4 h-4" /> Upload files
                </button>
                <button onClick={() => setCreateFolderModalOpen(true)} className="btn-ghost inline-flex items-center gap-2">
                  <Folder className="w-4 h-4" /> Add folder
                </button>
              </div>
            </div>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center h-64 w-full">
            <div className="w-10 h-10 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
          </div>
        ) : (
          <div className="space-y-3">
            {visibleEntries.length === 0 ? (
              <div className="glass-panel p-12 text-center">
                <Upload className="w-20 h-20 text-slate-600 mx-auto mb-4" />
                <h3 className="text-lg font-semibold text-white mb-2">This folder is empty.</h3>
                <p className="text-slate-400 text-sm mb-3">
                  Drag and drop or <button onClick={() => setUploadModalOpen(true)} className="text-[#f38020] underline">select from computer</button>
                </p>
                <p className="text-slate-500 text-xs">Files larger than 300 MB can be uploaded using the S3 Compatibility API or Workers</p>
              </div>
            ) : (
              <div className="space-y-2">
                {visibleEntries.map((child) => renderExplorerEntry(child))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Upload Modal */}
      <Modal
        isOpen={uploadModalOpen}
        onClose={() => {
          setUploadModalOpen(false);
          setDragActive(false);
        }}
        title="Upload files"
        maxWidth="lg"
        footer={(
          <div className="flex gap-3 justify-end">
            <button onClick={() => {
              setUploadModalOpen(false);
              setDragActive(false);
            }} className="btn-ghost">Cancel</button>
            <button onClick={handleUpload} disabled={!selectedFiles?.length || uploading} className="btn-orange inline-flex items-center gap-2 disabled:opacity-50">
              {uploading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />} Upload files
            </button>
          </div>
        )}
      >
        <div className="space-y-4">
          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragActive(false);
              if (event.dataTransfer.files?.length) {
                setSelectedFiles(event.dataTransfer.files);
              }
            }}
            className={`rounded-xl border-2 border-dashed p-8 text-center transition-all ${dragActive ? 'border-[#f38020] bg-[#f38020]/10' : 'border-white/15 bg-black/20'}`}
          >
            <input
              id="bucket-upload-input"
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                setSelectedFiles(event.target.files);
              }}
            />
            <label htmlFor="bucket-upload-input" className="flex cursor-pointer flex-col items-center gap-3">
              <Upload className="w-10 h-10 text-[#f38020]" />
              <div>
                <p className="text-lg font-semibold text-white">Drag and drop files here</p>
                <p className="mt-1 text-sm text-slate-400">or click to browse from your device</p>
              </div>
            </label>
          </div>

          {selectedFiles?.length ? (
            <div className="max-h-56 space-y-2 overflow-auto rounded-lg border border-white/10 bg-black/20 p-3">
              {Array.from(selectedFiles).map((file) => (
                <div key={`${file.name}-${file.size}`} className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/10 px-3 py-2 text-sm text-slate-300">
                  <span className="truncate">{file.name}</span>
                  <span className="text-xs text-slate-500">{(file.size / 1024).toFixed(1)} KB</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-slate-400">No files selected yet.</p>
          )}
        </div>
      </Modal>

      {/* Create Folder Modal */}
      <Modal
        isOpen={createFolderModalOpen}
        onClose={() => setCreateFolderModalOpen(false)}
        title="Create folder"
        maxWidth="sm"
        footer={(
          <div className="flex gap-3 justify-end">
            <button onClick={() => setCreateFolderModalOpen(false)} disabled={creatingFolder} className="btn-ghost">Cancel</button>
            <button onClick={confirmCreateFolder} disabled={!newFolderName.trim() || creatingFolder} className="px-4 py-2 rounded-lg bg-[#f38020] hover:bg-[#ff9a3c] text-white font-semibold">
              {creatingFolder ? <RefreshCw className="w-4 h-4 animate-spin" /> : 'Create'}
            </button>
          </div>
        )}
      >
        <div className="space-y-3">
          <p className="text-sm text-slate-400">Enter a name for the new folder. Folder names will be sanitized.</p>
          <input value={newFolderName} onChange={(e) => setNewFolderName(e.target.value)} placeholder="Folder name" className="w-full rounded-md border border-white/10 bg-black/20 px-3 py-2 text-white" />
        </div>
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
        title="Delete Object"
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
            <p className="text-white font-semibold text-lg">Delete this file?</p>
            <p className="text-slate-400 text-sm mt-1">{itemToDelete?.key}</p>
          </div>
        </div>
      </Modal>
    </AppLayout>
  );
}
