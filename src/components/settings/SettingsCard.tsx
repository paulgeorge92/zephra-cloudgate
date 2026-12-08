'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { RequestResponse } from '@shared/types';

export const settingsCard = 'glass-panel flex min-w-0 flex-col p-4 sm:p-6';
export const settingsActions = 'mt-auto flex flex-wrap items-center justify-end gap-2 pt-6';

export function SettingsCardHeader({ id, title, icon: Icon, accent }: {
  id: string;
  title: string;
  icon: LucideIcon;
  accent: string;
}) {
  return <header className="mb-5 flex items-center gap-3 border-b border-white/10 pb-4">
    <div className={`flex size-10 shrink-0 items-center justify-center rounded-xl border ${accent}`}>
      <Icon className="size-5" aria-hidden="true" />
    </div>
    <h2 id={id} className="text-lg font-bold text-white sm:text-xl">{title}</h2>
  </header>;
}

type SettingsData<T> = { status: 'loading' | 'failed' } | { status: 'ready'; value: T | null };

export function SettingsResource<T>({ load, subject, children }: {
  load: () => Promise<{ data: RequestResponse<T> }>;
  subject: string;
  children: (value: T | null) => ReactNode;
}) {
  const [result, setResult] = useState<SettingsData<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void load().then(({ data }) => {
      if (!data.success) throw new Error(data.message);
      if (active) setResult({ status: 'ready', value: data.result ?? null });
    }).catch(() => {
      if (active) setResult({ status: 'failed' });
    });
    return () => { active = false; };
  }, [attempt, load]);

  if (result.status === 'ready') return children(result.value);
  if (result.status === 'loading') return <p role="status" className="text-sm text-slate-400">Loading {subject}…</p>;
  return <p role="alert" className="text-sm text-amber-200">
    Could not load {subject}.{' '}
    <button type="button" className="underline" onClick={() => {
      setResult({ status: 'loading' });
      setAttempt(value => value + 1);
    }}>Try again</button>
  </p>;
}
