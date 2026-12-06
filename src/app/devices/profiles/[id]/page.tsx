'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { IdCard, Pencil, Settings2, Target, Trash2 } from 'lucide-react';
import type { DeviceProfile, DeviceProfileRegistration, DeviceProfileSettings } from '@shared/types';
import AppLayout from '@/components/layout/AppLayout';
import { deleteDeviceProfile, getDeviceProfile, getProfileDeletionPreview, getProfileRegistrations } from '@/lib/api';
import { toast } from '@/lib/toast';
import { DetailFields, DetailPanel, SectionEmpty, SectionError, SectionLoading, useDeviceData } from '../../[id]/device-detail-ui';
import { formatDeviceDate } from '../../device-display';
import { ProfileRouting } from '../profile-routing';
import { deviceProfilesHref, ProfileHeader, ProfileBadges, ProfileDialog, ProfileTargeting, profileHref, profileError, profileSettingDisplay, profileSettingLabel, requireProfileData } from '../profile-ui';

export default function DeviceProfileDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <AppLayout compactNavigation><ProfileDetail key={id} id={id} /></AppLayout>;
}

function ProfileDetail({ id }: { id: string }) {
  const { result, reload } = useDeviceData(id, getDeviceProfile, 'CloudGate could not load this device profile.');
  const [deleting, setDeleting] = useState(false);
  const profile = result && 'value' in result ? result.value : null;
  const router = useRouter();

  return <div className="mx-auto max-w-360">
    <ProfileHeader title={profile?.name ?? 'Device profile'} actions={profile && <>
      <Link href={`${profileHref(profile.id)}/edit`} className="btn-orange text-sm"><Pencil aria-hidden className="h-4 w-4" /> Edit profile</Link>
      {!profile.isDefault && <button type="button" className="btn-ghost inline-flex items-center gap-2 text-sm text-red-300" onClick={() => setDeleting(true)}>
        <Trash2 aria-hidden className="h-4 w-4" /> Delete profile
      </button>}
    </>}>
      {profile && <><ProfileBadges profile={profile} />{profile.settings.description && <p className="mt-2 wrap-break-word">{profile.settings.description}</p>}</>}
    </ProfileHeader>
    {!result ? <SectionLoading label="Loading device profile" /> : 'error' in result ? <SectionError message={result.error} retry={reload} /> : profile && (
      <div className="space-y-5">
        <DetailPanel title="Targeting and order" icon={Target}>
          <div className="grid gap-4 lg:grid-cols-2 lg:gap-5">
            <DetailFields fields={[
              ['Cloudflare profile ID', <span key="device-profile-id" className="font-mono text-xs">{profile.cloudflareId || '—'}</span>],
              ['Evaluation order', profile.isDefault ? 'Default fallback' : profile.settings.precedence],
            ]} />
            <p className="text-xs text-slate-400">{profile.isDefault ? 'Cloudflare uses this profile if a device matches no higher-priority profile.' : 'Cloudflare applies the first enabled profile that matches a device. Lower precedence numbers are evaluated first.'}</p>
          </div>
          {profile.settings.match && <div className="mt-4"><ProfileTargeting expression={profile.settings.match} showSource /></div>}
        </DetailPanel>
        <DetailPanel title="Client settings" icon={Settings2}>
          <ProfileSettingsReadout profile={profile} />
        </DetailPanel>
        {profile.type === 'warp' && <ProfileRouting id={profile.id} />}
        <ProfileRegistrationPanel id={profile.id} />
      </div>
    )}
    {deleting && profile && <ProfileDeleteDialog profile={profile} onClose={() => setDeleting(false)} onDeleted={() => router.replace(deviceProfilesHref)} />}
  </div>;
}

function ProfileSettingsReadout({ profile }: { profile: DeviceProfile }) {
  const general = new Set(['description', 'match', 'name', 'precedence', 'enabled']);
  const fields = (Object.keys(profile.settings) as (keyof DeviceProfileSettings)[]).filter(key => !general.has(key)).sort((a, b) => profileSettingLabel(a).localeCompare(profileSettingLabel(b)));
  if (!fields.length) return <SectionEmpty>No client settings were reported for this profile.</SectionEmpty>;
  return <DetailFields fields={fields.map(key => [profileSettingLabel(key), profileSettingDisplay(profile.settings[key])])} optional className="lg:grid-cols-3 2xl:grid-cols-4" />;
}

function ProfileRegistrationPanel({ id }: { id: string }) {
  const { result, reload } = useDeviceData(id, getProfileRegistrations, 'CloudGate could not load registrations for this profile.');
  return <DetailPanel title="Active registrations" icon={IdCard} subtitle="Registrations Cloudflare currently associates with this profile.">
    {!result ? <SectionLoading label="Loading active registrations" /> : 'error' in result ? <SectionError message={result.error} retry={reload} /> :
      <RegistrationRows registrations={result.value ?? []} />}
  </DetailPanel>;
}

function RegistrationRows({ registrations }: { registrations: DeviceProfileRegistration[] }) {
  if (!registrations.length) return <SectionEmpty>No active registrations for this profile.</SectionEmpty>;
  return <ul className="max-h-70 divide-y divide-white/8 overflow-y-auto rounded-xl border border-white/8">
    {registrations.map(registration => <li key={registration.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 py-2.5 text-sm">
      <div className="min-w-0">
        <Link href={`/devices/${encodeURIComponent(registration.deviceId)}`} className="wrap-break-word font-medium text-orange-300 hover:underline">{registration.deviceName}</Link>
        {registration.email && <p className="wrap-break-word text-xs text-slate-400">{registration.email}</p>}
      </div>
      <p className="text-xs text-slate-400">{formatDeviceDate(registration.lastSeen) || 'Last seen unknown'}</p>
    </li>)}
  </ul>;
}

function ProfileDeleteDialog({ profile, onClose, onDeleted }: { profile: DeviceProfile; onClose: () => void; onDeleted: () => void }) {
  const { result, reload } = useDeviceData(profile.id, getProfileDeletionPreview, 'CloudGate could not check deletion impact.');
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const preview = result && 'value' in result ? result.value : null;

  function refreshPreview() { setError(''); setAcknowledged(false); reload(); }

  async function confirm() {
    if (busy || !acknowledged || !preview?.confirmation || error) return;
    setBusy(true);
    try {
      const { data } = await deleteDeviceProfile(profile.id, preview.confirmation);
      requireProfileData(data, 'CloudGate could not confirm profile deletion.');
      toast.success('Device profile deleted.');
      onDeleted();
    } catch (failure) {
      setError(profileError(failure).message);
      setAcknowledged(false);
      toast.failure(failure, 'Could not delete the device profile.');
      setBusy(false);
    }
  }

  return <ProfileDialog onClose={onClose} title={`Delete ${profile.name}`} busy={busy} footer={<>
    <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
    <button type="button" className="rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-45"
      disabled={busy || !acknowledged || !preview?.confirmation || !!error} onClick={confirm}>{busy ? 'Deleting…' : 'Delete profile'}</button>
  </>}>
    {!result ? <SectionLoading label="Checking registrations and references" /> : 'error' in result ? <SectionError message={result.error} retry={refreshPreview} /> : preview && (
      <div className="space-y-4">
        <div><h3 className="mb-2 text-sm font-semibold text-white">Active registrations ({preview.registrations.length})</h3>
          <RegistrationRows registrations={preview.registrations} />
        </div>
        {preview.references.length > 0 ? <div className="space-y-2">
          <p role="alert" className="text-sm text-amber-200">Remove these references before deleting the profile.</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-slate-200">{preview.references.map(reference => <li key={`${reference.kind}-${reference.id}`}>
            {reference.name} <span className="text-slate-400">· {reference.kind}</span>
          </li>)}</ul>
          <button type="button" className="btn-ghost text-sm" onClick={refreshPreview}>Check references again</button>
        </div> : <>
          <p className="text-sm text-slate-300">After deletion, Cloudflare will reevaluate which profile applies to affected registrations using the current evaluation order.</p>
          <label className="flex items-start gap-2 text-sm text-slate-200"><input type="checkbox" className="mt-0.5 accent-orange-500" checked={acknowledged}
            disabled={busy || !!error} onChange={event => setAcknowledged(event.target.checked)} /> I confirm that this profile can be deleted.</label>
        </>}
        {error && <SectionError message={error} retry={refreshPreview} action="Check impact again" />}
      </div>
    )}
  </ProfileDialog>;
}
