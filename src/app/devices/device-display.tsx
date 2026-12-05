import { isAxiosError } from 'axios';
import { Laptop, Smartphone } from 'lucide-react';
import type { Device, DeviceProfileSummary } from '@shared/types';

const osNames: Record<string, string> = {
  windows: 'Windows', mac: 'macOS', macos: 'macOS', linux: 'Linux',
  android: 'Android', ios: 'iOS', chromeos: 'ChromeOS', browser: 'Browser',
};

export const deviceDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', hour12: false });
const deviceRelativeTime = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

export function DeviceTypeIcon({ type, className }: { type?: string; className: string }) {
  if (type === 'android' || type === 'ios') return <Smartphone aria-hidden className={className} />;
  return <Laptop aria-hidden className={className} />;
}

export function deviceName(device: Device) {
  return device.name?.trim() || devicePlatform(device.device_type) || 'Unknown device';
}

export function devicePlatform(type?: string) {
  const key = type?.toLowerCase();
  return key && Object.hasOwn(osNames, key) ? osNames[key] : type;
}

export function deviceOs(device: Device) {
  return [devicePlatform(device.device_type), device.os_version, device.os_version_extra].filter(Boolean).join(' ');
}

export function deviceModel(device: Device) {
  const manufacturer = device.manufacturer?.trim();
  return [manufacturer && `${manufacturer.charAt(0).toUpperCase()}${manufacturer.slice(1)}`, device.model].filter(Boolean).join(' ');
}

export function profileName(profile?: DeviceProfileSummary) {
  return profile?.name?.trim() || (profile?.default ? 'Default' : profile?.id);
}

export function formatDeviceDate(value?: string | null) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? deviceDate.format(time) : undefined;
}

export function deviceRecency(value: string | null | undefined, now: number) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time) || time > now) return { label: 'Last seen unknown', style: 'border-white/10 bg-white/5 text-slate-400' };
  if (now - time < 86_400_000) return { label: 'Seen in last 24h', style: 'border-sky-400/20 bg-sky-400/10 text-sky-300' };
  return { label: 'Seen over 24h ago', style: 'border-white/10 bg-white/5 text-slate-300' };
}

export function telemetryAge(timestamp: string, now: number) {
  const minutes = Math.round((Date.parse(timestamp) - now) / 60_000);
  if (!Number.isFinite(minutes)) return undefined;
  if (minutes >= 0) return 'Observed just now';
  return `Observed ${deviceRelativeTime.format(minutes, 'minute')}`;
}

export function warpMode(mode?: string) {
  if (mode === 'warp+doh') return 'WARP + DNS';
  if (mode === 'doh') return 'DNS only';
  if (mode === 'warp') return 'WARP';
  return mode;
}

export function warpStatus(status?: string) {
  switch (status?.toLowerCase()) {
    case 'connected': return { label: 'Connected', color: 'text-emerald-300', dot: 'bg-emerald-400' };
    case 'disconnected': return { label: 'Disconnected', color: 'text-rose-300', dot: 'bg-rose-400' };
    case 'connecting': return { label: 'Connecting', color: 'text-amber-300', dot: 'bg-amber-400' };
    default: return { label: status?.replace(/[_-]/g, ' ')?.trim() || 'Unknown', color: 'text-slate-300', dot: 'bg-slate-500' };
  }
}

export function deviceRequestError(error: unknown, fallback: string) {
  if (isAxiosError<{ message?: string }>(error)) {
    return { message: error.response?.data?.message || fallback, status: error.response?.status };
  }
  return { message: error instanceof Error ? error.message || fallback : fallback, status: undefined };
}
