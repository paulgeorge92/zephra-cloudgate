'use client';

import Link from 'next/link';
import { useCallback, useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { DeviceAction, DeviceAssignmentPreview, DeviceAssignmentRequest, DeviceDetail, DeviceProfileType } from '@shared/types';
import { deviceProfileTags } from '@shared/device-profile-fields';
import { applyDeviceAction, changeDeviceAssignment, getDeviceActionReview, getRevocationReview, patchDeviceTags, previewDeviceAssignment, revokeDeviceRegistration } from '@/lib/api';
import { toast } from '@/lib/toast';
import { deviceName, deviceRequestError, profileName } from '../device-display';
import { loadProfileInventory, ProfileDialog, profileHref, ProfilePick, profileTypeLabel, profileTypes, requireProfileData } from '../profiles/profile-ui';
import { DetailFields, SectionError, SectionLoading, useDeviceData } from './device-detail-ui';

const managedTags = new Set<string>(Object.values(deviceProfileTags));
const cancel = (onClose: () => void, busy: boolean) =>
  <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>;

export function DeviceActionDialog({ id, action, onClose, onSaved }: {
  id: string; action: DeviceAction; onClose: () => void; onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [reviewRequired, setReviewRequired] = useState(false);
  const deleting = action === 'delete';
  const label = deleting ? 'Delete device' : 'Revoke WARP access';
  const load = useCallback((deviceId: string, signal: AbortSignal) => getDeviceActionReview(deviceId, action, signal), [action]);
  const { result, reload } = useDeviceData(id, load, 'CloudGate could not load the affected registrations.');
  const review = result && 'value' in result ? result.value : null;

  async function apply() {
    if (!review?.confirmation || reviewRequired) return;
    setBusy(true);
    try {
      const { data } = await applyDeviceAction(id, action, review.confirmation);
      requireProfileData(data, 'CloudGate could not verify the device action.');
      toast.success(deleting ? 'Device deleted.' : 'WARP access revoked.');
      onSaved();
    } catch (error) {
      toast.error(deviceRequestError(error, 'CloudGate could not complete the device action.').message);
      setReviewRequired(true);
    } finally {
      setBusy(false);
    }
  }

  return <ProfileDialog title={label} busy={busy} onClose={onClose} footer={<>
    {cancel(onClose, busy)}
    {reviewRequired ? <button type="button" className="btn-ghost" onClick={() => { reload(); setReviewRequired(false); }}>
      Reload review
    </button> : <button type="button" onClick={apply} disabled={busy || !review?.confirmation}
      className="btn-ghost border-rose-400/30 text-rose-300">{busy ? (deleting ? 'Deleting…' : 'Revoking…') : label}</button>}
  </>}>
    <div className="space-y-4">
      {reviewRequired ? <p className="text-sm text-slate-300">Reload the review to check the current Cloudflare state.</p> :
        !result ? <SectionLoading label="Loading affected registrations" /> : 'error' in result ? <SectionError message={result.error} retry={reload} /> :
          review && <>
            <DetailFields fields={[['Device', review.deviceName], ['Device ID', review.deviceId]]} />
            <p className="text-sm text-slate-300">{deleting
              ? 'Cloudflare will remove this device and all of its registrations and release their virtual IPs.'
              : 'Cloudflare will revoke all active WARP registrations on this device and keep their records and virtual IPs.'}</p>
            {review.registrations.length > 0 ? <div>
              <h3 className="mb-2 text-sm font-semibold text-slate-200">Affected registrations ({review.registrations.length})</h3>
              <ul className="divide-y divide-white/10 rounded-lg border border-white/10">
                {review.registrations.map(registration => <li key={registration.id} className="px-3 py-2 text-sm">
                  <div className="wrap-break-word font-medium text-slate-200">{registration.user?.email || registration.user?.name || 'Enrolled user unreported'}</div>
                  <div className="wrap-break-word text-xs text-slate-400">
                    {registration.registration_type === 'warp' ? 'WARP' : 'Browser Extension'} · {registration.status} · {registration.id}
                  </div>
                </li>)}
              </ul>
            </div> : <p className="text-sm text-slate-400">{deleting ? 'No remaining registrations were found.' : 'This device has no active WARP registrations.'}</p>}
            <p className="rounded-lg border border-amber-400/20 bg-amber-400/5 p-3 text-sm text-amber-200">
              The client can enroll again if its user or service token is still eligible.
            </p>
          </>}
    </div>
  </ProfileDialog>;
}

export function DeviceTagEditor({ device, onClose, onSaved }: { device: DeviceDetail; onClose: () => void; onSaved: () => void }) {
  const base = useId();
  const [rows, setRows] = useState(() => Object.entries(device.tags).filter(([key]) => !managedTags.has(key))
    .map(([key, value], id) => ({ id, key, value })));
  const [nextId, setNextId] = useState(rows.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    const entries = rows.map(row => [row.key, row.value] as const);
    if (entries.some(([key]) => !/^[^:\s]{1,128}$/.test(key) || managedTags.has(key)) ||
        new Set(entries.map(([key]) => key)).size !== entries.length) {
      setError('Enter distinct tag keys without spaces or colons. Profile tags are managed through Assign profile.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const after = Object.fromEntries([...Object.entries(device.tags).filter(([key]) => managedTags.has(key)), ...entries]);
      const { data } = await patchDeviceTags(device.id, { before: device.tags, after });
      requireProfileData(data, 'CloudGate could not save device tags.');
      toast.success('Device tags saved.');
      onSaved();
    } catch (error) {
      const message = deviceRequestError(error, 'CloudGate could not save device tags.').message;
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  return <ProfileDialog title="Edit device tags" busy={busy} onClose={onClose}
    footer={<>{cancel(onClose, busy)}<button type="submit" form={base} className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save tags'}</button></>}>
    <form id={base} className="space-y-4" onSubmit={event => { event.preventDefault(); void save(); }}>
      <p className="text-sm text-slate-400">Use the same tag across devices to find them together. Tag changes can affect Cloudflare rules that use them.</p>
      {rows.map((row, index) => <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
        <label className="space-y-1 text-xs text-slate-400">Key <span className="sr-only">for tag {index + 1}</span>
          <input required maxLength={128} className="input-glass w-full" value={row.key} placeholder="group" disabled={busy}
            onChange={event => setRows(current => current.map(item => item.id === row.id ? { ...item, key: event.target.value } : item))} />
        </label>
        <label className="space-y-1 text-xs text-slate-400">Value <span className="sr-only">for tag {index + 1}</span>
          <input maxLength={256} className="input-glass w-full" value={row.value} placeholder="office" disabled={busy}
            onChange={event => setRows(current => current.map(item => item.id === row.id ? { ...item, value: event.target.value } : item))} />
        </label>
        <button type="button" aria-label={`Remove tag ${row.key || index + 1}`} className="btn-ghost p-2.5 text-rose-300" disabled={busy}
          onClick={() => setRows(current => current.filter(item => item.id !== row.id))}><Trash2 aria-hidden className="h-4 w-4" /></button>
      </div>)}
      <button type="button" className="btn-ghost inline-flex items-center gap-2" disabled={busy}
        onClick={() => { setRows(current => [...current, { id: nextId, key: '', value: '' }]); setNextId(value => value + 1); }}>
        <Plus aria-hidden className="h-4 w-4" /> Add tag
      </button>
      {error && <SectionError message={error} />}
    </form>
  </ProfileDialog>;
}

export function RequestedProfiles({ tags }: { tags: DeviceDetail['tags'] }) {
  return <DetailFields optional fields={profileTypes.flatMap(({ value, label }) => {
    const id = tags[deviceProfileTags[value]];
    return id ? [[`${label} request`, <Link key={id} href={profileHref(id)} className="font-mono text-xs text-orange-300 hover:underline">{id}</Link>]] : [];
  })} />;
}

export function DeviceAssignmentDialog({ device, onClose, onSaved }: { device: DeviceDetail; onClose: () => void; onSaved: () => void }) {
  const base = useId();
  const [type, setType] = useState<DeviceProfileType>('warp');
  const [selected, setSelected] = useState('');
  const [review, setReview] = useState<DeviceAssignmentPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inventory = useDeviceData(device.id, loadProfileInventory, 'CloudGate could not load device profiles.');
  const choices = inventory.result && 'value' in inventory.result ? inventory.result.value : undefined;
  const profileError = choices?.errors.find(item => item.scope === type);
  const currentRequest = device.tags[deviceProfileTags[type]];
  const profiles = choices?.profiles.filter(profile => profile.type === type && !profile.isDefault && profile.settings.enabled === true) ?? [];
  const items = [
    { value: '', label: 'Choose a profile…' },
    ...(currentRequest ? [{ value: 'clear', label: 'Clear requested assignment' }] : []),
    ...profiles.map(profile => ({ value: profile.id, label: profile.name })),
  ];

  async function submit() {
    if (!selected) return;
    const target: DeviceAssignmentRequest = { type, profileId: selected === 'clear' ? null : selected };
    setError('');
    setBusy(true);
    try {
      if (!review) {
        const { data } = await previewDeviceAssignment(device.id, target);
        setReview(requireProfileData(data, 'CloudGate could not review the assignment.'));
      } else {
        const { data } = await changeDeviceAssignment(device.id, { ...target, confirmation: review.confirmation });
        requireProfileData(data, 'CloudGate could not save the assignment.');
        toast.success(target.profileId ? 'Profile assignment requested.' : 'Profile assignment request cleared.');
        onSaved();
      }
    } catch (error) {
      const message = deviceRequestError(error, 'CloudGate could not complete the profile assignment.').message;
      setError(message);
      if (review) toast.error(message);
      setReview(undefined);
    } finally {
      setBusy(false);
    }
  }

  return <ProfileDialog title="Assign device profile" onClose={onClose} busy={busy} footer={<>
    {review ? <button type="button" className="btn-ghost" disabled={busy} onClick={() => setReview(undefined)}>Back</button> : cancel(onClose, busy)}
    <button type="button" className="btn-primary" disabled={!selected || busy} onClick={submit}>
      {busy ? (review ? 'Saving…' : 'Reviewing…') : review ? 'Confirm assignment' : 'Review assignment'}
    </button>
  </>}>
    <div className="space-y-4">
      <p className="text-sm text-slate-400">{deviceName(device)} · Cloudflare applies the first enabled profile that matches this client.</p>
      {review ? <>
        <DetailFields fields={[
          ['Requested change', review.profileName || 'Clear requested assignment'],
          ['Client', profileTypeLabel(review.type)],
          ['Evaluation order', review.precedence],
          ['Last observed profile', profileName(review.observedProfile)],
        ]} optional />
        {review.previousMatch && review.previousMatch !== review.proposedMatch && <div className="space-y-2 text-sm">
          <p className="text-slate-300">Current profile targeting</p>
          <pre className="rounded-lg bg-white/5 p-3 text-xs wrap-break-word whitespace-pre-wrap">{review.previousMatch}</pre>
          <p className="text-slate-300">Proposed profile targeting</p>
          <pre className="rounded-lg bg-white/5 p-3 text-xs wrap-break-word whitespace-pre-wrap">{review.proposedMatch}</pre>
        </div>}
        {review.higherPriority.length > 0 && <div className="rounded-lg border border-amber-400/25 bg-amber-400/5 p-3 text-sm text-amber-200">
          <p>These profiles may take priority if they also match this device.</p>
          <ul className="mt-2 list-inside list-disc">{review.higherPriority.map(profile => <li key={profile.id}>{profile.name} (order {profile.precedence})</li>)}</ul>
        </div>}
        <p className="text-sm text-slate-400">{review.profileId ? `This sets ${review.tag} on the physical device. Check the last observed profile after the client refreshes its settings.` :
          'Cloudflare will evaluate the device against the current profile conditions after the assignment tag is removed.'}</p>
      </> : <>
        <label htmlFor={`${base}-type`} className="block text-sm font-medium text-slate-300">Client type</label>
        <ProfilePick id={`${base}-type`} value={type} items={profileTypes} disabled={busy} onChange={next => { setType(next); setSelected(''); setError(''); }} />
        {!inventory.result ? <SectionLoading label="Loading profiles" /> : 'error' in inventory.result ? (
          <SectionError message={inventory.result.error} retry={inventory.reload} />
        ) : profileError && <SectionError message={profileError.message} retry={inventory.reload} />}
        {items.length > 1 && <div className="space-y-2">
          <label htmlFor={`${base}-profile`} className="block text-sm font-medium text-slate-300">Profile</label>
          <ProfilePick id={`${base}-profile`} value={selected} items={items} disabled={busy} onChange={next => { setSelected(next); setError(''); }} />
        </div>}
        {choices && !profileError && items.length === 1 && <p className="text-sm text-slate-400">There are no enabled custom profiles for this client type.</p>}
      </>}
      {error && <SectionError message={error} />}
    </div>
  </ProfileDialog>;
}

export function RegistrationRevocationDialog({ id, registrationId, onClose, onSaved }: {
  id: string; registrationId: string; onClose: () => void; onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback((deviceId: string, signal: AbortSignal) => getRevocationReview(deviceId, registrationId, signal), [registrationId]);
  const { result, reload } = useDeviceData(id, load, 'CloudGate could not verify the registration.');
  const review = result && 'value' in result ? result.value : null;

  async function revoke() {
    if (!review || review.revokedAt) return;
    setBusy(true);
    setError('');
    try {
      const { data } = await revokeDeviceRegistration(id, registrationId, review.confirmation);
      requireProfileData(data, 'CloudGate could not verify revocation.');
      toast.success('WARP registration revoked.');
      onSaved();
    } catch (error) {
      const message = deviceRequestError(error, 'CloudGate could not confirm the revocation.').message;
      setError(message);
      toast.error(message);
      reload();
    } finally {
      setBusy(false);
    }
  }

  return <ProfileDialog title="Revoke WARP registration" busy={busy} onClose={onClose} footer={<>
    {cancel(onClose, busy)}
    <button type="button" onClick={revoke} disabled={busy || !review || !!review.revokedAt}
      className="btn-ghost border-rose-400/30 text-rose-300">{busy ? 'Revoking…' : 'Revoke registration'}</button>
  </>}>
    <div className="space-y-4">
      {!result ? <SectionLoading label="Verifying this device and registration" /> : 'error' in result ? <SectionError message={result.error} retry={reload} /> : review && <>
        <DetailFields fields={[
          ['Device', review.deviceName], ['Enrolled user', review.user?.email || review.user?.name || 'Unreported'], ['Registration ID', review.registrationId],
        ]} />
        <p className="text-sm text-slate-300">{review.revokedAt ? 'Cloudflare reports this registration as revoked.' :
          'This revokes the selected WARP enrollment. The client can enroll again if the user remains eligible.'}</p>
      </>}
      {error && <SectionError message={error} />}
    </div>
  </ProfileDialog>;
}
