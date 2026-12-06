'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { MonitorCog, Settings2, Target } from 'lucide-react';
import { warpProfileFlags, warpProfileNumbers } from '@shared/device-profile-fields';
import type { DeviceProfile, DeviceProfileSettings, DeviceProfileType } from '@shared/types';
import { createDeviceProfile, updateDeviceProfile } from '@/lib/api';
import { loadProfileTargeting, profileTargetingSource } from '@/lib/device-profile-targeting';
import { toast } from '@/lib/toast';
import { DetailFields, DetailPanel, SectionError, useDeviceData } from '../[id]/device-detail-ui';
import { ProfileTargetingEditor } from './profile-targeting-editor';
import { deviceProfilesHref, loadProfileInventory, ProfileDialog, ProfileHeader, ProfileTargeting, profileError, profileHref, ProfilePick, profileSettingDisplay, profileSettingLabel, profileTypeLabel, profileTypes, requireProfileData } from './profile-ui';

const defaultProxy = { proxy_enabled: true, proxy_control: 'unlocked' } as const;
const newProfileSettings: DeviceProfileSettings = { name: '', enabled: false };
const warpModes = [
  { value: '', label: 'Cloudflare default' }, { value: 'warp', label: 'Traffic and DNS' }, { value: '1dot1', label: 'DNS only' },
  { value: 'proxy', label: 'Local proxy' }, { value: 'postureonly', label: 'Device posture only' }, { value: 'tunnelonly', label: 'Traffic only' },
] as const;
const protocols = [{ value: '', label: 'Cloudflare default' }, { value: 'masque', label: 'MASQUE' }, { value: 'wireguard', label: 'WireGuard' }];

export function DeviceProfileEditor({ profile }: { profile?: DeviceProfile }) {
  const [settings, setSettings] = useState<DeviceProfileSettings>(profile?.settings ?? newProfileSettings);
  const [type, setType] = useState<DeviceProfileType>(profile?.type ?? 'warp');
  const [review, setReview] = useState<DeviceProfileSettings>();
  const [targeting, setTargeting] = useState(() => loadProfileTargeting(profile?.settings.match));
  const [targetingError, setTargetingError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saveStatus, setSaveStatus] = useState<number>();
  const inventory = useDeviceData('profiles', loadProfileInventory, 'CloudGate could not load the evaluation order.');
  const router = useRouter();
  const custom = !profile?.isDefault;
  const back = profile ? profileHref(profile.id) : deviceProfilesHref;

  function change<Key extends keyof DeviceProfileSettings>(field: Key, value: DeviceProfileSettings[Key]) {
    setSettings(current => ({ ...current, [field]: value }));
  }

  function chooseType(next: DeviceProfileType) {
    if (profile || type === next) return;
    setType(next);
    setSettings(({ name, description, enabled, match, precedence }) => ({ name, description, enabled, match, precedence,
      ...(next === 'browser_extension' ? { browser_extension_config: defaultProxy } : {}) }));
  }

  function prepare(event: FormEvent) {
    event.preventDefault();
    setError('');
    let match: string | undefined;
    try {
      match = profileTargetingSource(targeting);
      if (match && match.length > 10_000) throw new Error('Enter a targeting expression of up to 10,000 characters.');
    } catch (failure) {
      setTargetingError(failure instanceof Error ? failure.message : 'Complete the targeting conditions.');
      document.getElementById('profile-targeting-editor')?.scrollIntoView({ block: 'start' });
      return;
    }
    const proposed = { ...settings, match };
    const changed = Object.fromEntries((Object.keys(proposed) as (keyof DeviceProfileSettings)[]).filter(key => proposed[key] !== undefined &&
      (profile ? JSON.stringify(proposed[key]) !== JSON.stringify(profile.settings[key]) : proposed[key] !== '')).map(key => [key, proposed[key]]));
    if (!Object.keys(changed).length) { setError('Make a change before saving.'); return; }
    setReview(changed);
  }

  async function save() {
    if (!review || saving || saveStatus === 409) return;
    setSaving(true);
    setError('');
    try {
      const { data } = await (profile ? updateDeviceProfile(profile.id, profile.revision, review) : createDeviceProfile(type, review));
      const saved = requireProfileData(data, 'CloudGate could not confirm the updated device profile.');
      toast.success(profile ? 'Device profile saved.' : 'Device profile created.');
      router.replace(profileHref(saved.id));
    } catch (failure) {
      const details = profileError(failure);
      setError(details.message);
      setSaveStatus(details.status);
      toast.failure(failure, 'Could not save the device profile.');
      setSaving(false);
    }
  }

  const mode = settings.service_mode_v2?.mode ?? '';
  const protocol = settings.tunnel_protocol ?? '';
  const proxy = settings.browser_extension_config ?? defaultProxy;
  const entries = inventory.result && 'value' in inventory.result ? inventory.result.value : null;
  const order = [...(entries?.profiles ?? []).filter(item => item.type === type && item.id !== profile?.id).map(item => ({
    key: item.id, name: item.name, precedence: item.settings.precedence, isDefault: item.isDefault, enabled: item.settings.enabled,
  })), { key: 'current', name: settings.name || profile?.name || 'New profile', precedence: settings.precedence, isDefault: !custom, enabled: settings.enabled }]
    .sort((a, b) => Number(a.isDefault) - Number(b.isDefault) || (a.precedence ?? Number.MAX_SAFE_INTEGER) - (b.precedence ?? Number.MAX_SAFE_INTEGER));

  return <div className="mx-auto max-w-360">
    <ProfileHeader title={profile ? `Edit ${profile.name}` : 'New device profile'} back={back} backLabel={profile ? 'Back to profile' : 'Device Profiles'}>
      {profile ? profileTypeLabel(type) : 'Configure targeting and client settings.'}
    </ProfileHeader>
    <form className="space-y-5" onSubmit={prepare}>
      <DetailPanel title="Profile details" icon={Settings2}>
        <div className="grid gap-4 md:grid-cols-2">
          {custom && <label className="block text-sm text-slate-300">Name
            <input required autoComplete="off" maxLength={100} className="input-glass mt-1" value={settings.name ?? ''} onChange={event => change('name', event.target.value)} /></label>}
          {!profile && <div><label htmlFor="device-profile-type" className="mb-1 block text-sm text-slate-300">Profile type</label>
            <ProfilePick id="device-profile-type" value={type} items={profileTypes} onChange={chooseType} /></div>}
          <label className="block text-sm text-slate-300 md:col-span-2">Description
            <textarea rows={2} maxLength={500} className="input-glass mt-1 resize-y" value={settings.description ?? ''} onChange={event => change('description', event.target.value)} /></label>
          {custom && <label className="flex items-center gap-2 text-sm text-slate-200"><input type="checkbox" className="accent-orange-500"
            checked={settings.enabled === true} onChange={event => change('enabled', event.target.checked)} /> Enable this profile</label>}
        </div>
      </DetailPanel>

      {custom && <DetailPanel title="Targeting and precedence" icon={Target} subtitle="Cloudflare applies the first enabled profile that matches.">
        <ProfileTargetingEditor draft={targeting} onChange={next => { setTargeting(next); setTargetingError(''); }} />
        {targetingError && <p role="alert" className="mt-3 text-sm text-amber-200">{targetingError}</p>}
        <label className="mt-4 block text-sm text-slate-300">Precedence
          <input type="number" min={0} step={1} className="input-glass mt-1 max-w-64" value={settings.precedence ?? ''}
            placeholder="Cloudflare assigned" onChange={event => change('precedence', event.target.value === '' ? (profile?.settings.precedence ?? undefined) : event.target.valueAsNumber)} />
        </label>
      </DetailPanel>}

      <DetailPanel title={type === 'warp' ? 'WARP client settings' : 'Browser Extension proxy'} icon={MonitorCog}>
        {type === 'warp' ? <div className="space-y-5">
          <div className="grid gap-4 md:grid-cols-2">
            <div><label htmlFor="profile-service-mode" className="mb-1 block text-sm text-slate-300">Service mode</label>
              <ProfilePick id="profile-service-mode" value={mode} items={availableOptions(warpModes, mode, !!profile?.settings.service_mode_v2)}
                onChange={value => change('service_mode_v2', value ? { mode: value, ...(value === 'proxy' && settings.service_mode_v2?.port ? { port: settings.service_mode_v2.port } : {}) } : undefined)} /></div>
            <div><label htmlFor="profile-tunnel-protocol" className="mb-1 block text-sm text-slate-300">Tunnel protocol</label>
              <ProfilePick id="profile-tunnel-protocol" value={protocol} items={availableOptions(protocols, protocol, !!profile?.settings.tunnel_protocol)} onChange={value => change('tunnel_protocol', value || undefined)} /></div>
            {mode === 'proxy' && <label className="block text-sm text-slate-300">Local proxy port
              <input type="number" min={1} max={65535} step={1} className="input-glass mt-1" value={settings.service_mode_v2?.port ?? ''}
                onChange={event => change('service_mode_v2', { mode, ...(event.target.value !== '' ? { port: event.target.valueAsNumber } : {}) })} /></label>}
            <label className="block text-sm text-slate-300">Support URL
              <input type="url" maxLength={2048} className="input-glass mt-1" value={settings.support_url ?? ''} onChange={event => change('support_url', event.target.value)} /></label>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {(Object.keys(warpProfileNumbers) as (keyof typeof warpProfileNumbers)[]).map(key => <label key={key} className="block text-sm text-slate-300">{warpProfileNumbers[key]}
              <input type="number" min={0} step={1} className="input-glass mt-1" value={settings[key] ?? ''} onChange={event => change(key, event.target.value === '' ? undefined : event.target.valueAsNumber)} />
            </label>)}
          </div>
          <div className="grid gap-3 border-t border-white/8 pt-4 md:grid-cols-2">
            {(Object.keys(warpProfileFlags) as (keyof typeof warpProfileFlags)[]).map(key => <label key={key} className="flex items-start gap-2 text-sm text-slate-300">
              <input type="checkbox" className="mt-0.5 accent-orange-500" checked={settings[key] === true} onChange={event => change(key, event.target.checked)} />{warpProfileFlags[key]}
            </label>)}
          </div>
          {profile && <Link href={`${profileHref(profile.id)}#profile-routing`} className="inline-block text-sm font-medium text-orange-300 hover:underline">Manage Split Tunnels and Local Domain Fallback</Link>}
        </div> : <div className="grid gap-4 md:grid-cols-2">
          <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" className="accent-orange-500" checked={proxy.proxy_enabled}
            onChange={event => change('browser_extension_config', { ...proxy, proxy_enabled: event.target.checked })} /> Enable browser proxy</label>
          <div><label htmlFor="browser-proxy-control" className="mb-1 block text-sm text-slate-300">Browser proxy control</label>
            <ProfilePick id="browser-proxy-control" value={proxy.proxy_control} items={[{ value: 'unlocked', label: 'User can turn it off' }, { value: 'locked', label: 'Locked on' }]}
              onChange={proxy_control => change('browser_extension_config', { ...proxy, proxy_control })} /></div>
        </div>}
      </DetailPanel>
      {!review && error && <SectionError message={error} />}
      <div className="flex flex-wrap justify-end gap-2"><Link href={back} className="btn-ghost text-sm">Cancel</Link><button type="submit" className="btn-orange text-sm">Review changes</button></div>
    </form>

    {review && <ProfileDialog title="Review device profile" busy={saving} onClose={() => setReview(undefined)} footer={<>
      <button type="button" className="btn-ghost text-sm" disabled={saving} onClick={() => setReview(undefined)}>Back to editing</button>
      <button type="button" className="btn-orange text-sm disabled:opacity-50" disabled={saving || saveStatus === 409} onClick={save}>
        {saving ? 'Saving…' : profile ? 'Save profile' : 'Create profile'}
      </button>
    </>}>
      <div className="space-y-4">
        <DetailFields fields={(Object.keys(review) as (keyof DeviceProfileSettings)[]).filter(key => key !== 'match').map(key => [profileSettingLabel(key), profileSettingDisplay(review[key])])} />
        {review.match !== undefined && <div className="space-y-2">
          <h3 className="text-sm font-semibold text-white">Targeting expression</h3>
          {review.match.trim() ? <ProfileTargeting expression={review.match} /> : <p className="text-sm text-slate-400">Clear targeting expression</p>}
        </div>}
        {custom && <>
          <div><h3 className="mb-2 text-sm font-semibold text-white">Proposed evaluation order · {profileTypeLabel(type)}</h3>
            <ol className="max-h-52 divide-y divide-white/8 overflow-y-auto rounded-xl border border-white/8">
              {order.map(item => <li key={item.key} className={`flex flex-wrap justify-between gap-1 px-3 py-2 text-xs ${item.key === 'current' ? 'bg-orange-400/8 text-orange-300' : 'text-slate-300'}`}>
                <span className="wrap-break-word">{item.name}{item.enabled === false ? ' · Disabled' : ''}</span><span>{item.isDefault ? 'Fallback' : item.precedence ?? 'Cloudflare assigned'}</span>
              </li>)}
            </ol>
            {(!entries || entries.errors.some(issue => issue.scope === type || (issue.scope === 'default' && type === 'warp'))) && <p className="mt-2 text-xs text-amber-200">The complete Cloudflare evaluation order is unavailable.</p>}
          </div>
          {settings.enabled && !(review.match ?? profile?.settings.match)?.trim() && <p className="text-sm text-amber-200">This enabled profile has no targeting expression. Review which devices it can match before saving.</p>}
        </>}
        {!custom && <p className="text-sm text-amber-200">Changes to the Default profile apply to devices that use the fallback settings.</p>}
        {error && <SectionError message={error} retry={saveStatus === 409 ? () => window.location.reload() : undefined} action="Reload current profile" />}
      </div>
    </ProfileDialog>}
  </div>;
}

function availableOptions(items: readonly { value: string; label: string }[], current: string, existing: boolean) {
  const options = existing && current ? items.filter(item => item.value) : [...items];
  if (!options.some(item => item.value === current)) options.push({ value: current, label: current });
  return options;
}
