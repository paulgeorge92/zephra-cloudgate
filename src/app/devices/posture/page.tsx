'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import { getDevicePostureRules } from '@/lib/api';
import { SectionEmpty, SectionError, SectionLoading, useDeviceData } from '../[id]/device-detail-ui';
import { ProfileHeader } from '../profiles/profile-ui';
import { postureTypeLabel } from './posture-fields';

const loadChecks = (_id: string, signal: AbortSignal) => getDevicePostureRules(signal);

export default function DevicePosturePage() {
  const { result, reload } = useDeviceData('posture', loadChecks, 'CloudGate could not load posture checks.');
  const [search, setSearch] = useState('');
  const rules = result && 'value' in result ? result.value ?? [] : [];
  const term = search.trim().toLowerCase();
  const filtered = rules.filter(rule => !term || [rule.name, postureTypeLabel(rule.type), rule.description].some(value => value?.toLowerCase().includes(term)));

  return <AppLayout compactNavigation>
    <ProfileHeader back="/devices" backLabel="Devices" title="Device Posture">Review and edit the checks Cloudflare uses to evaluate devices.</ProfileHeader>
    <div className="mb-5">
      <label htmlFor="search-posture" className="sr-only">Search posture checks</label>
      <input id="search-posture" type="search" className="input-glass w-full sm:w-72" placeholder="Search posture checks…" value={search}
        onChange={event => setSearch(event.target.value)} />
    </div>
    {!result ? <SectionLoading label="Loading posture checks" /> : 'error' in result ? <SectionError message={result.error} retry={reload} /> :
      filtered.length === 0 ? <SectionEmpty>{term ? 'No matching posture checks.' : 'Cloudflare has no configured posture checks.'}</SectionEmpty> :
        <div className="grid gap-3 lg:grid-cols-2">
          {filtered.map(rule => <Link key={rule.id} href={`/devices/posture/${encodeURIComponent(rule.id)}`}
            className="glass-panel flex min-w-0 items-start gap-3 p-4 text-left hover:border-orange-400/35 sm:p-5">
            <ShieldCheck aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-orange-400" />
            <span className="min-w-0 flex-1">
              <span className="block wrap-break-word font-semibold text-white">{rule.name}</span>
              <span className="mt-1 block text-xs text-slate-400">{postureTypeLabel(rule.type)}{rule.enabled === false && ' · Disabled'}</span>
              {rule.description && <span className="mt-2 block wrap-break-word text-sm text-slate-300">{rule.description}</span>}
            </span>
            <ArrowRight aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
          </Link>)}
        </div>}
  </AppLayout>;
}
