'use client';

import { Activity, Cpu, Fingerprint, Globe, ShieldCheck, Tag, UserRound, Wifi } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import type { DeviceDetail, DeviceNetworkAddress, DeviceTelemetry } from '@shared/types';
import { devicePlatform, formatDeviceDate, profileName, warpMode, warpStatus } from '../device-display';
import { DetailFields, DetailPanel, flag, measure, SectionEmpty } from './device-detail-ui';
import { DeviceAssignmentDialog, DeviceTagEditor, RequestedProfiles } from './device-control';

export function DeviceOverview({ device, reload }: { device: DeviceDetail; reload: () => void }) {
  const [editor, setEditor] = useState<'assignment' | 'tags'>();
  const tags = Object.entries(device.tags).sort(([first], [second]) => first.localeCompare(second));
  const profile = device.profile;
  const onSaved = () => { setEditor(undefined); reload(); };

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="space-y-5">
        <DetailPanel title="Hardware and software" icon={Cpu}>
          <DetailFields fields={[
            ['Manufacturer', device.manufacturer ? <span key="manufacturer" className="capitalize">{device.manufacturer}</span> : undefined],
            ['Model', device.model], ['Operating system', devicePlatform(device.device_type)], ['OS version', device.os_version],
            ['OS build', device.os_version_extra], ['Installed client version', device.client_version], ['Serial number', device.serial_number],
            ['Hardware ID', device.hardware_id], ['MAC address', device.mac_address], ['Last reported public IP', device.public_ip],
          ]} />
        </DetailPanel>
        <DetailPanel title="Device record" icon={Fingerprint}>
          <DetailFields fields={[
            ['Physical device ID', <span key="device-id" className="font-mono text-xs">{device.id}</span>],
            ['Enrolled', formatDeviceDate(device.created_at)], ['Inventory updated', formatDeviceDate(device.updated_at)],
            ['Last seen', formatDeviceDate(device.last_seen_at)], ['Multi-user device', flag(device.multiuser, 'Yes', 'No')], ['Deleted', formatDeviceDate(device.deleted_at)],
          ]} optional />
        </DetailPanel>
      </div>
      <div className="space-y-5">
        <DetailPanel title="Last seen user" icon={UserRound}>
          {device.user?.email || device.user?.name || device.user?.id ? (
            <DetailFields fields={[
              ['Name', device.user.name], ['Email', device.user.email], ['Cloudflare user ID', device.user.id],
            ]} optional />
          ) : <SectionEmpty>Cloudflare has no last-seen user for this device.</SectionEmpty>}
        </DetailPanel>
        <DetailPanel title="Last observed device profile" icon={ShieldCheck}
          action={!device.deleted_at && <button type="button" className="btn-ghost text-sm" onClick={() => setEditor('assignment')}>Assign profile</button>}>
          {profile ? <DetailFields fields={[
            ['Profile', <Link key="profile-link" href={`/devices/profiles/${encodeURIComponent(profile.id)}`} className="text-orange-300 hover:underline">{profileName(profile)}</Link>], ['Profile ID', profile.id], ['Default profile', flag(profile.default, 'Yes', 'No')],
            ['Profile updated', formatDeviceDate(profile.updated_at)], ['Profile status', profile.deleted ? 'Deleted' : undefined],
          ]} optional /> : <SectionEmpty>No profile was returned with the last-seen registration.</SectionEmpty>}
          <div className="mt-4 empty:hidden"><RequestedProfiles tags={device.tags} /></div>
        </DetailPanel>
        <DetailPanel title="Device tags" icon={Tag}
          action={!device.deleted_at && <button type="button" className="btn-ghost text-sm" onClick={() => setEditor('tags')}>Edit tags</button>}>
          {tags.length ? <dl className="flex flex-wrap gap-2">
            {tags.map(([key, value]) => <div key={key} className="flex max-w-full flex-wrap items-center gap-x-2 rounded-lg border border-white/10 bg-white/4 px-3 py-2 text-xs">
              <dt className="wrap-break-word font-semibold text-slate-300">{key}</dt>
              <dd className="wrap-break-word text-slate-200">{value || '—'}</dd>
            </div>)}
          </dl> : <SectionEmpty>No device tags.</SectionEmpty>}
        </DetailPanel>
      </div>
      {editor === 'tags' && <DeviceTagEditor device={device} onClose={() => setEditor(undefined)} onSaved={onSaved} />}
      {editor === 'assignment' && <DeviceAssignmentDialog device={device} onClose={() => setEditor(undefined)} onSaved={onSaved} />}
    </div>
  );
}

export function DeviceConnectivity({ telemetry }: { telemetry: DeviceTelemetry }) {
  const network: [string, string | undefined][] = [
    ['Connection type', telemetry.connectionType], ['Wi-Fi network', telemetry.networkSsid],
    ['Wi-Fi signal', measure(telemetry.wifiStrengthDbm, ' dBm')], ['WARP upstream RTT', measure(telemetry.upstreamRttMs, ' ms')],
    ['WARP downstream RTT', measure(telemetry.downstreamRttMs, ' ms')], ['Receive rate', rate(telemetry.networkRcvdBps)],
    ['Send rate', rate(telemetry.networkSentBps)],
  ];
  const system: [string, string | undefined][] = [
    ['Battery level', measure(telemetry.batteryPct, '%')], ['Charging', flag(telemetry.batteryCharging, 'Yes', 'No')],
    ['Battery cycles', measure(telemetry.batteryCycles)], ['CPU usage', measure(telemetry.cpuPct, '%')],
    ['Memory usage', measure(telemetry.ramUsedPct, '%')], ['Available memory', measure(telemetry.ramAvailableKb, ' KB')],
    ['Disk usage', measure(telemetry.diskUsagePct, '%')], ['Disk read', rate(telemetry.diskReadBps)], ['Disk write', rate(telemetry.diskWriteBps)],
  ];
  const addressGroups: [string, DeviceNetworkAddress[]][] = [
    ['Device addresses', telemetry.deviceAddresses], ['Gateway addresses', telemetry.gatewayAddresses], ['ISP addresses', telemetry.ispAddresses],
  ];
  const state = warpStatus(telemetry.status);

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <DetailPanel title="WARP connection" icon={Activity} subtitle={`Latest sample · ${formatDeviceDate(telemetry.timestamp) ?? 'Time unavailable'}`}>
        <DetailFields fields={[
          ['Reported status', <span key="status" className={`capitalize ${state.color}`}>{state.label}</span>],
          ['Mode', warpMode(telemetry.mode)], ['Cloudflare location', telemetry.colo], ['Tunnel protocol', telemetry.tunnelType],
          ['Handshake latency', measure(telemetry.handshakeLatencyMs, ' ms')], ['Estimated loss', measure(telemetry.estimatedLossPct, '%')],
          ['Client version in sample', telemetry.version], ['Reporting registration ID', telemetry.registrationId],
          ['Always On', flag(telemetry.alwaysOn)], ['WARP switch locked', flag(telemetry.switchLocked, 'Yes', 'No')],
          ['Firewall enabled', flag(telemetry.firewallEnabled, 'Yes', 'No')],
        ]} optional />
      </DetailPanel>
      {network.some(([, value]) => value !== undefined) && <DetailPanel title="Network measurements" icon={Wifi}>
        <DetailFields fields={network} optional />
      </DetailPanel>}
      {system.some(([, value]) => value !== undefined) && <DetailPanel title="System measurements" icon={Cpu}>
        <DetailFields fields={system} optional />
      </DetailPanel>}
      {addressGroups.some(([, entries]) => entries?.length) && <DetailPanel title="Observed network addresses" icon={Globe}>
        <div className="space-y-4">
          {addressGroups.filter(([, entries]) => entries?.length).map(([label, entries]) => <div key={label} className="border-t border-white/8 pt-3">
            <h3 className="mb-2 text-xs font-medium text-slate-400">{label}</h3>
            <ul className="space-y-2">{entries.map(entry => <li key={entry.address} className="wrap-break-word text-sm text-slate-200">
              <span className="font-mono text-xs">{entry.address}</span>
              <span className="ml-2 text-xs text-slate-400">{[entry.asn ? `AS${entry.asn}` : undefined, entry.organization, entry.location].filter(Boolean).join(' · ')}</span>
            </li>)}</ul>
          </div>)}
        </div>
      </DetailPanel>}
    </div>
  );
}

function rate(value?: number) {
  if (value == null) return undefined;
  if (value >= 1_000_000) return measure(value / 1_000_000, ' MB/s');
  if (value >= 1_000) return measure(value / 1_000, ' kB/s');
  return measure(value, ' B/s');
}
