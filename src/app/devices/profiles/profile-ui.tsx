'use client';

import Link from 'next/link';
import { ArrowLeft, SlidersHorizontal, X } from 'lucide-react';
import { Dialog } from '@base-ui/react/dialog';
import type { ReactNode } from 'react';
import type { DeviceProfile, DeviceProfileSettings, DeviceProfileType } from '@shared/types';
import { warpProfileFlags, warpProfileNumbers } from '@shared/device-profile-fields';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { RawWirefilter, WirefilterConditionTree } from '@/components/cloudflare/WirefilterConditions';
import { getDeviceProfiles } from '@/lib/api';
import { parseWirefilter } from '@/lib/wirefilter-syntax';
import { profileTargetingLabels } from '@/lib/device-profile-targeting';
import { deviceRequestError } from '../device-display';

export const profileTypes = [
  { value: 'warp', label: 'WARP' }, { value: 'browser_extension', label: 'Browser Extension' },
] as const;

export const deviceProfilesHref = '/devices/profiles';
export const profileHref = (id: string) => `${deviceProfilesHref}/${encodeURIComponent(id)}`;
export const loadProfileInventory = (_id: string, signal: AbortSignal) => getDeviceProfiles(signal);

export function ProfileTargeting({ expression, showSource = false }: { expression: string; showSource?: boolean }) {
  const parsed = parseWirefilter(expression);
  if (!parsed) return null;
  const label = 'Targeting Wirefilter expression';
  if (parsed.kind === 'raw') return <RawWirefilter label={label} expression={expression} />;
  return <div className="space-y-2">
    <WirefilterConditionTree expression={parsed} fieldLabels={profileTargetingLabels} />
    {showSource && <details>
      <summary className="w-fit cursor-pointer text-xs text-slate-400 hover:text-white">View saved Wirefilter</summary>
      <div className="mt-2"><RawWirefilter label={label} expression={expression} /></div>
    </details>}
  </div>;
}

export function profileTypeLabel(type: DeviceProfileType) {
  return type === 'warp' ? 'WARP' : 'Browser Extension';
}

export function profileSettingLabel(key: string) {
  const labels: Record<string, string> = { ...warpProfileFlags, ...warpProfileNumbers, name: 'Name', description: 'Description', enabled: 'Enabled',
    match: 'Targeting expression', precedence: 'Precedence', service_mode_v2: 'WARP service mode', tunnel_protocol: 'Tunnel protocol',
    support_url: 'Support URL', browser_extension_config: 'Browser proxy' };
  return labels[key] || key;
}

export function profileSettingDisplay(value: DeviceProfileSettings[keyof DeviceProfileSettings]) {
  if (value === undefined || value === '') return undefined;
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (typeof value !== 'object') return value;
  if ('mode' in value) return value.port ? `${value.mode} · Port ${value.port}` : value.mode;
  return value.proxy_enabled ? `Enabled · ${value.proxy_control}` : `Disabled · ${value.proxy_control}`;
}

export function requireProfileData<T>(data: { success: boolean; result?: T | null; message?: string }, fallback: string): T {
  if (!data.success || data.result == null) throw new Error(data.message || fallback);
  return data.result;
}

export function profileError(error: unknown) {
  return deviceRequestError(error, 'CloudGate could not complete the device profile request.');
}

export function ProfileHeader({ back = deviceProfilesHref, backLabel = 'Device Profiles', title, children, actions }: {
  back?: string; backLabel?: string; title: string; children?: ReactNode; actions?: ReactNode;
}) {
  return <header className="mb-7">
    <Link href={back} className="mb-4 inline-flex items-center gap-2 text-sm text-slate-400 hover:text-white">
      <ArrowLeft aria-hidden className="h-4 w-4" /> {backLabel}
    </Link>
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-orange-400/20 bg-orange-400/10 text-orange-400">
          <SlidersHorizontal aria-hidden className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h1 className="wrap-break-word text-2xl font-bold text-white sm:text-3xl">{title}</h1>
          {children && <div className="mt-1.5 text-sm text-slate-400">{children}</div>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
    </div>
  </header>;
}

export function ProfileBadges({ profile }: { profile: DeviceProfile }) {
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    <span className="rounded-md border border-white/10 bg-white/5 px-2 py-1 text-slate-300">{profileTypeLabel(profile.type)}</span>
    {profile.isDefault ? <span className="rounded-md bg-orange-400/10 px-2 py-1 text-orange-300">Default</span> :
      profile.settings.enabled !== undefined && <span className={`rounded-md px-2 py-1 ${profile.settings.enabled ? 'bg-emerald-400/10 text-emerald-300' : 'bg-white/5 text-slate-400'}`}>
        {profile.settings.enabled ? 'Enabled' : 'Disabled'}
      </span>}
  </div>;
}

export function ProfilePick<T extends string>({ id, value, items, onChange, disabled }: {
  id: string; value: T; items: readonly { value: T; label: string }[]; onChange: (value: T) => void; disabled?: boolean;
}) {
  return <Select value={value} items={items} disabled={disabled} onValueChange={next => { if (next !== null) onChange(next); }}>
    <SelectTrigger id={id} className="w-full" />
    <SelectContent>{items.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
  </Select>;
}

export function ProfileDialog({ title, children, footer, busy = false, onClose }: {
  title: string; children: ReactNode; footer: ReactNode; busy?: boolean; onClose: () => void;
}) {
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
      <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-white/12 bg-[#111216] shadow-2xl">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 px-4 py-4 sm:px-6">
          <Dialog.Title className="wrap-break-word text-lg font-semibold text-white">{title}</Dialog.Title>
          <Dialog.Close aria-label="Close" disabled={busy} className="rounded-md p-1.5 text-slate-400 hover:bg-white/8 hover:text-white disabled:opacity-50"><X aria-hidden className="h-4 w-4" /></Dialog.Close>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">{children}</div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-white/10 px-4 py-4 sm:px-6">{footer}</div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}
