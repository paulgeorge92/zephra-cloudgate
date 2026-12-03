'use client';

import { useEffect, useId, useState, type ChangeEvent } from 'react';
import { File as FileIcon, X } from 'lucide-react';
import { normalizeServerLogoUrl, SERVER_LOGO_MAX_BYTES, SERVER_LOGO_MEDIA_TYPES } from '@shared/server-branding';
import ServerLogo from './ServerLogo';

export default function ServerLogoFields({ url, file, disabled, onChange }: {
  url?: string;
  file: File | null;
  disabled?: boolean;
  onChange: (url: string, file: File | null) => void;
}) {
  const id = useId();
  const [preview, setPreview] = useState<{ file: File; url: string }>();
  const [error, setError] = useState('');
  const previewUrl = preview && preview.file === file ? preview.url : undefined;

  useEffect(() => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setPreview({ file, url: reader.result });
    };
    reader.readAsDataURL(file);
    return () => { reader.onload = null; reader.abort(); };
  }, [file]);

  function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!selected) return;
    if (selected.type && !SERVER_LOGO_MEDIA_TYPES.some((type) => type === selected.type)) {
      setError('Choose a PNG, JPEG, or WebP image.');
      return;
    }
    if (!selected.size || selected.size > SERVER_LOGO_MAX_BYTES) {
      setError('Choose a nonempty image that is 2 MiB or smaller.');
      return;
    }
    setError('');
    onChange('', selected);
  }

  return (
    <fieldset disabled={disabled} className="flex flex-col gap-4 sm:flex-row">
      <legend className="sr-only">Server logo</legend>
      <div className="space-y-2">
        <p className="text-xs font-semibold text-white">Logo Preview</p>
        <ServerLogo key={previewUrl || url} src={previewUrl || normalizeServerLogoUrl(url || '')} className="h-20 w-20 rounded-2xl border border-white/10" iconClassName="h-9 w-9" />
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex items-center gap-3">
          <label className="input-glass flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-slate-300 focus-within:ring-2 focus-within:ring-orange-400">
            <input type="file" accept={SERVER_LOGO_MEDIA_TYPES.join(',')} onChange={selectFile} aria-describedby={`${id}-help`} className="sr-only" aria-label="Choose logo file" />
            <FileIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span className="truncate text-sm">{file?.name || (url ? 'Replace Logo' : 'Choose Logo File')}</span>
          </label>
          {(file || url) && (
            <button type="button" aria-label="Remove logo" title="Remove logo" onClick={() => { setError(''); onChange('', null); }} className="rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-red-400 transition-colors hover:bg-red-500/20">
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          )}
        </div>
        <p id={`${id}-help`} className="text-xs text-slate-400">PNG, JPEG, or WebP, up to 2 MiB.</p>
        {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
        <div>
          <label htmlFor={`${id}-url`} className="mb-2 block text-xs font-semibold text-white">Logo URL (optional)</label>
          <input id={`${id}-url`} type="text" value={url || ''} onChange={(event) => { setError(''); onChange(event.target.value, null); }} placeholder="https://…" className="input-glass" />
        </div>
      </div>
    </fieldset>
  );
}
