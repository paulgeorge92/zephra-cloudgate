'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Tabs } from '@base-ui/react/tabs';
import { Activity, ArrowLeft, Clock3, Copy, Fingerprint, FlaskConical, IdCard, RefreshCw, ShieldCheck, ShieldOff, Trash2, Wifi, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import AppLayout from '@/components/layout/AppLayout';
import ManageInCloudflare, { useCloudflareAccountId } from '@/components/cloudflare/ManageInCloudflare';
import { getDevice, getDeviceTelemetry } from '@/lib/api';
import { toast } from '@/lib/toast';
import { DeviceTypeIcon, deviceModel, deviceName, deviceOs, formatDeviceDate, profileName, telemetryAge, warpStatus } from '../device-display';
import { DetailPanel, SectionEmpty, SectionError, SectionLoading, useDeviceData } from './device-detail-ui';
import { DeviceConnectivity, DeviceOverview } from './device-overview';
import { DeviceDiagnostics, DeviceRegistrations } from './device-activity';
import { DeviceActionDialog } from './device-control';
import type { DeviceAction } from '@shared/types';

const tabs = [
  { value: 'overview', label: 'Overview', icon: Fingerprint },
  { value: 'connectivity', label: 'Connectivity', icon: Wifi },
  { value: 'registrations', label: 'Registrations', icon: IdCard },
  { value: 'diagnostics', label: 'Diagnostics', icon: FlaskConical },
];

export default function DeviceDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <AppLayout compactNavigation><DeviceDetailBody key={id} id={id} /></AppLayout>;
}

function DeviceDetailBody({ id }: { id: string }) {
  const router = useRouter();
  const accountId = useCloudflareAccountId();
  const inventory = useDeviceData(id, getDevice, 'CloudGate could not load this device.');
  const device = inventory.result && 'value' in inventory.result ? inventory.result.value : null;
  const telemetry = useDeviceData(device?.id, getDeviceTelemetry, 'CloudGate could not load WARP telemetry.');
  const snapshot = telemetry.result && 'value' in telemetry.result ? telemetry.result.value : null;
  const status = warpStatus(snapshot?.status);
  const [tab, setTab] = useState('overview');
  const [action, setAction] = useState<DeviceAction>();

  async function copyDeviceId() {
    try {
      await navigator.clipboard.writeText(id);
      toast.success('Device ID copied.');
    } catch {
      toast.error('Could not copy the device ID.');
    }
  }

  return (
    <div className="mx-auto max-w-360 space-y-5 sm:space-y-6">
      <Link href="/devices" className="inline-flex items-center gap-2 text-sm font-medium text-slate-400 hover:text-white">
        <ArrowLeft aria-hidden className="h-4 w-4" /> Back to Devices
      </Link>

      {!device ? (
        <div className="glass-panel p-5 sm:p-6">
          {!inventory.result ? <SectionLoading label="Loading device details" /> : (
            <SectionError message={'error' in inventory.result ? inventory.result.error : 'Cloudflare did not return this device.'}
              retry={'status' in inventory.result && inventory.result.status === 404 ? undefined : inventory.reload} />
          )}
        </div>
      ) : (
        <>
          <header className="overflow-hidden rounded-2xl border border-orange-400/15 bg-linear-to-br from-orange-400/10 via-white/3 to-white/2 p-4 sm:p-6 lg:p-8">
            <div className="flex flex-wrap items-start justify-between gap-5">
              <div className="flex min-w-0 items-start gap-3 sm:gap-4">
                <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-orange-400/25 bg-orange-400/10 text-orange-400 shadow-[0_0_25px_rgba(243,128,32,0.1)] sm:h-16 sm:w-16">
                  <DeviceTypeIcon type={device.device_type} className="h-6 w-6 sm:h-7 sm:w-7" />
                </div>
                <div className="min-w-0">
                  <h1 className="wrap-break-word text-2xl leading-tight font-bold text-white sm:text-3xl">{deviceName(device)}</h1>
                  <p className="mt-1 wrap-break-word text-sm text-slate-300">{[deviceModel(device), deviceOs(device)].filter(Boolean).join(' · ')}</p>
                  <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-400">
                    <code className="min-w-0 wrap-break-word">{device.id}</code>
                    <button type="button" title="Copy device ID" aria-label="Copy device ID" onClick={copyDeviceId}
                      className="shrink-0 rounded-md p-1.5 hover:bg-white/10 hover:text-white"><Copy aria-hidden className="h-3.5 w-3.5" /></button>
                    {device.deleted_at && <span className="rounded bg-rose-400/10 px-2 py-1 text-rose-300">Deleted</span>}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <ManageInCloudflare accountId={accountId} target={{ kind: 'device', id: device.id }} />
                {!device.deleted_at && <>
                  <button type="button" className="btn-ghost inline-flex items-center gap-2 text-sm" onClick={() => setAction('revoke')}>
                    <ShieldOff aria-hidden className="h-4 w-4" /> Revoke WARP access
                  </button>
                  <button type="button" className="btn-ghost inline-flex items-center gap-2 border-rose-400/25 text-sm text-rose-300" onClick={() => setAction('delete')}>
                    <Trash2 aria-hidden className="h-4 w-4" /> Delete device
                  </button>
                </>}
              </div>
            </div>

            <dl className="mt-6 grid grid-cols-1 gap-2.5 min-[360px]:grid-cols-2 xl:grid-cols-4">
              <SummaryTile icon={Activity} label="WARP status" value={snapshot ? (
                <span className={`inline-flex items-center gap-2 capitalize ${status.color}`}><span className={`h-2 w-2 shrink-0 rounded-full ${status.dot}`} />{status.label}</span>
              ) : !telemetry.result ? 'Checking…' : 'error' in telemetry.result ? 'Unavailable' : 'No recent telemetry'}
                note={snapshot && telemetry.result && 'receivedAt' in telemetry.result ? telemetryAge(snapshot.timestamp, telemetry.result.receivedAt) : undefined} />
              <SummaryTile icon={Clock3} label="Last seen" value={formatDeviceDate(device.last_seen_at) || 'Unknown'} note="Device inventory" />
              <SummaryTile icon={ShieldCheck} label="Last observed profile" value={profileName(device.profile) || 'Unreported'}
                note={device.profile?.deleted ? 'Deleted profile' : device.profile?.default ? 'Default profile' : undefined} />
              <SummaryTile icon={IdCard} label="Active registrations" value={device.active_registrations ?? 'Unknown'} />
            </dl>
          </header>

          <Tabs.Root value={tab} onValueChange={value => { if (typeof value === 'string') setTab(value); }}>
            <Tabs.List aria-label="Device detail sections" className="mb-5 grid grid-cols-2 gap-1 rounded-xl border border-white/8 bg-white/3 p-1.5 sm:flex sm:w-fit">
              {tabs.map(tab => <Tabs.Tab key={tab.value} value={tab.value} className="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-2.5 text-left text-xs font-semibold text-slate-400 transition-colors hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-orange-400 data-active:bg-orange-400/15 data-active:text-orange-300 sm:gap-2 sm:px-4 sm:text-sm">
                <tab.icon aria-hidden className="h-4 w-4 shrink-0" />{tab.label}
              </Tabs.Tab>)}
            </Tabs.List>
            <Tabs.Panel value="overview"><DeviceOverview device={device} reload={inventory.reload} /></Tabs.Panel>
            <Tabs.Panel value="connectivity" className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-slate-400">Latest observation in the last 60 minutes</p>
                <button type="button" className="btn-ghost inline-flex items-center gap-2 disabled:opacity-50" onClick={telemetry.reload} disabled={!telemetry.result}>
                  <RefreshCw aria-hidden className="h-4 w-4" /> Refresh telemetry
                </button>
              </div>
              {snapshot ? <DeviceConnectivity telemetry={snapshot} /> : (
                <DetailPanel title="WARP telemetry" icon={Activity}>
                  {!telemetry.result ? <SectionLoading label="Loading WARP telemetry" /> : 'error' in telemetry.result ? (
                    <SectionError message={telemetry.result.error} />
                  ) : <SectionEmpty>Cloudflare has no recent WARP telemetry for this device.</SectionEmpty>}
                </DetailPanel>
              )}
            </Tabs.Panel>
            <Tabs.Panel value="registrations"><DeviceRegistrations id={device.id} canRevoke={!device.deleted_at} onRevoked={inventory.reload} /></Tabs.Panel>
            <Tabs.Panel value="diagnostics"><DeviceDiagnostics id={device.id} /></Tabs.Panel>
          </Tabs.Root>
        </>
      )}
      {action && <DeviceActionDialog key={action} id={id} action={action} onClose={() => setAction(undefined)} onSaved={() => {
        setAction(undefined);
        if (action === 'delete') router.replace('/devices');
        else {
          setTab('registrations');
          inventory.reload();
        }
      }} />}
    </div>
  );
}

function SummaryTile({ icon: Icon, label, value, note }: { icon: LucideIcon; label: string; value: ReactNode; note?: string }) {
  return <div className="min-w-0 rounded-xl border border-white/8 bg-black/20 p-3.5 sm:p-4">
    <dt className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-400"><Icon aria-hidden className="h-4 w-4 text-orange-400/80" />{label}</dt>
    <dd className="mt-2 wrap-break-word text-sm font-semibold text-white sm:text-base">{value}</dd>
    {note && <dd className="mt-1 wrap-break-word text-xs text-slate-400">{note}</dd>}
  </div>;
}
