'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowUpRight, Plus, Search } from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import { SectionEmpty, SectionError, SectionLoading, useDeviceData } from '../[id]/device-detail-ui';
import { deviceProfilesHref, loadProfileInventory, ProfileBadges, ProfileHeader, profileHref, ProfilePick, profileTypeLabel, profileTypes } from './profile-ui';

const filters = [{ value: 'all', label: 'All profile types' }, ...profileTypes] as const;

export default function DeviceProfilesPage() {
  return <AppLayout compactNavigation><ProfileInventory /></AppLayout>;
}

function ProfileInventory() {
  const { result, reload } = useDeviceData('profiles', loadProfileInventory, 'CloudGate could not load Device Profiles.');
  const [query, setQuery] = useState('');
  const [type, setType] = useState<(typeof filters)[number]['value']>('all');
  const data = result && 'value' in result ? result.value : null;
  const term = query.trim().toLowerCase();
  const matches = data?.profiles.filter(profile => (type === 'all' || type === profile.type) &&
    [profile.name, profile.settings.description, profile.cloudflareId, profile.settings.match].some(value => value?.toLowerCase().includes(term))) ?? [];

  return <div className="mx-auto max-w-360">
    <ProfileHeader title="Device Profiles" back="/devices" backLabel="Back to Devices"
      actions={<Link href={`${deviceProfilesHref}/new`} className="btn-orange text-sm"><Plus aria-hidden className="h-4 w-4" /> New profile</Link>}>
      Configure how Cloudflare One clients connect and which settings they receive.
    </ProfileHeader>
    <div className="mb-5 grid gap-3 sm:grid-cols-[minmax(14rem,24rem)_13rem]">
      <div className="relative">
        <label htmlFor="search-device-profiles" className="sr-only">Search device profiles</label>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input id="search-device-profiles" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search device profiles..." className="input-glass pl-10" />
      </div>
      <div><label htmlFor="filter-device-profiles" className="sr-only">Profile type</label><ProfilePick id="filter-device-profiles" value={type} items={filters} onChange={setType} /></div>
    </div>
    {!result ? <SectionLoading label="Loading device profiles" /> : 'error' in result ? <SectionError message={result.error} retry={reload} /> : (
      <div className="space-y-5">
        {data?.errors.map(({ scope, message }) => <SectionError key={scope} message={`${scope === 'default' ? 'Default profile' : profileTypeLabel(scope)} · ${message}`} retry={reload} />)}
        {matches.length ? <ul className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {matches.map(profile => <li key={profile.id} className="glass-panel min-w-0">
            <Link href={profileHref(profile.id)} className="group block h-full rounded-xl p-5 focus-visible:outline-2 focus-visible:outline-orange-400">
              <div className="flex items-start justify-between gap-3">
                <h2 className="wrap-break-word text-lg font-semibold text-white">{profile.name}</h2>
                <ArrowUpRight aria-hidden className="h-4 w-4 shrink-0 text-slate-400 group-hover:text-orange-400" />
              </div>
              <div className="mt-3"><ProfileBadges profile={profile} /></div>
              {profile.settings.description && <p className="mt-3 line-clamp-2 wrap-break-word text-sm text-slate-400">{profile.settings.description}</p>}
              <div className="mt-4 border-t border-white/8 pt-3 text-xs text-slate-300">
                {profile.isDefault ? 'Fallback profile' : `Precedence ${profile.settings.precedence ?? 'unreported'}`}
                {profile.settings.match && <p className="mt-2 line-clamp-2 wrap-break-word font-mono text-slate-400">{profile.settings.match}</p>}
              </div>
            </Link>
          </li>)}
        </ul> : <SectionEmpty>{term || type !== 'all' ? 'No matching profiles.' : 'No device profiles were returned.'}</SectionEmpty>}
      </div>
    )}
  </div>;
}
