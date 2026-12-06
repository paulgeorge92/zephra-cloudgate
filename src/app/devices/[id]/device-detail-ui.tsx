'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { AlertCircle, LoaderCircle, type LucideIcon } from 'lucide-react';
import type { RequestResponse } from '@shared/types';
import { cn } from '@/lib/utils';
import { deviceRequestError } from '../device-display';

type SectionResult<T> = { key: string } & (
  { value: T | null; receivedAt: number } | { error: string; status?: number }
);

export function useDeviceData<T>(id: string | undefined, load: (id: string, signal: AbortSignal) => Promise<{ data: RequestResponse<T> }>, fallback: string) {
  const [result, setResult] = useState<SectionResult<T>>();
  const [revision, setRevision] = useState(0);
  const key = `${id}:${revision}`;

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    load(id, controller.signal).then(({ data }) => {
      if (!data.success || data.result === undefined) throw new Error(data.message || fallback);
      if (!controller.signal.aborted) setResult({ key, value: data.result, receivedAt: Date.now() });
    }).catch(error => {
      if (controller.signal.aborted) return;
      const { message, status } = deviceRequestError(error, fallback);
      setResult({ key, error: message, status });
    });
    return () => controller.abort();
  }, [id, key, load, fallback]);

  return { result: result?.key === key ? result : undefined, reload: () => setRevision(value => value + 1) };
}

export function DetailPanel({ title, subtitle, icon: Icon, className, contentClassName, children, action }: {
  title: string; subtitle?: string; icon: LucideIcon; className?: string; contentClassName?: string; children: ReactNode; action?: ReactNode;
}) {
  return (
    <section className={cn('glass-panel min-w-0 p-4 sm:p-6', className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2.5 text-base font-semibold text-white">
          <Icon aria-hidden className="h-[18px] w-[18px] shrink-0 text-orange-400" /> {title}
        </h2>
        {action}
      </div>
      {subtitle && <p className="mt-1 text-sm text-slate-400">{subtitle}</p>}
      <div className={cn('mt-5', contentClassName)}>{children}</div>
    </section>
  );
}

export function DetailFields({ fields, optional = false, className }: { fields: [string, ReactNode][]; optional?: boolean; className?: string }) {
  const rows = optional ? fields.filter(([, value]) => value != null && value !== '') : fields;
  if (!rows.length) return null;
  return <dl className={cn('grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2', className)}>
    {rows.map(([label, value]) => <div key={label} className="min-w-0 border-t border-white/8 pt-3">
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="mt-1 wrap-break-word text-sm font-medium text-slate-100">{value == null || value === '' ? '—' : value}</dd>
    </div>)}
  </dl>;
}

export function SectionLoading({ label }: { label: string }) {
  return <div role="status" className="flex min-h-20 items-center gap-2 text-sm text-slate-400">
    <LoaderCircle aria-hidden className="h-4 w-4 animate-spin text-orange-400" /> {label}
  </div>;
}

export function SectionError({ message, retry, action = 'Try again' }: { message: string; retry?: () => void; action?: string }) {
  return <div className="rounded-xl border border-amber-400/20 bg-amber-400/5 p-4">
    <p role="alert" className="flex items-start gap-2 text-sm text-amber-200"><AlertCircle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" /> {message}</p>
    {retry && <button type="button" onClick={retry} className="mt-3 text-sm font-semibold text-amber-200 underline underline-offset-4 hover:text-white">{action}</button>}
  </div>;
}

export function SectionEmpty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-white/12 px-4 py-5 text-sm text-slate-400">{children}</p>;
}

const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export function measure(value: number | null | undefined, unit = '') {
  return typeof value === 'number' && Number.isFinite(value) ? `${numberFormat.format(value)}${unit}` : undefined;
}

export function flag(value?: boolean, yes = 'On', no = 'Off') {
  return typeof value === 'boolean' ? (value ? yes : no) : undefined;
}
