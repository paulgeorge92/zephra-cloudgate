'use client';

import { useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import type { R2Object } from '@shared/types';
import { Modal } from '@/components/ui/Modal';
import { previewR2Object } from '@/lib/api';

type Preview = { image: string } | { text: string } | { error: string };

export default function BucketPreview({ bucket, file, onDownload, onClose }: {
  bucket: string;
  file: R2Object;
  onDownload: () => void;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<Preview>();

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void previewR2Object(bucket, file.key, controller.signal).then(async ({ data }) => {
      if (controller.signal.aborted) return;
      if (data.type === 'image/webp') {
        objectUrl = URL.createObjectURL(data);
        setPreview({ image: objectUrl });
      } else if (data.type.startsWith('text/plain')) {
        const text = await data.text();
        if (!controller.signal.aborted) setPreview({ text });
      } else {
        setPreview({ error: 'CloudGate received an unsupported preview format.' });
      }
    }).catch(error => {
      if (!controller.signal.aborted) setPreview({
        error: error instanceof Error && error.name !== 'AxiosError' ? error.message : 'CloudGate could not load this file for preview.',
      });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [bucket, file.key]);

  return <Modal isOpen onClose={onClose} title={file.name} maxWidth="xl" footer={
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className="btn-ghost" onClick={onClose}>Close preview</button>
      <button type="button" className="btn-orange inline-flex items-center gap-2" onClick={onDownload}>
        <Download aria-hidden size={16} /> Download
      </button>
    </div>
  }>
    <div className="max-h-[60vh] overflow-auto">
      {!preview ? <p role="status" className="flex items-center gap-2 text-sm text-slate-300">
        <RefreshCw aria-hidden size={16} className="animate-spin" /> Loading preview…
      </p> : 'error' in preview ? <p role="alert" className="text-sm text-amber-200">{preview.error}</p>
        : 'image' in preview ? (
          <img src={preview.image} className="max-h-[56vh] w-full rounded-lg object-contain" alt={file.name}
            onError={() => setPreview({ error: 'The browser could not display this image.' })} />
        ) : preview.text ? <pre className="whitespace-pre-wrap wrap-break-word text-sm text-slate-300">{preview.text}</pre>
          : <p className="text-sm text-slate-300">This file is empty.</p>}
    </div>
  </Modal>;
}
