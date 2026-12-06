'use client';

import { useParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Pencil, Settings2, ShieldCheck } from 'lucide-react';
import type { DevicePostureChanges, DevicePostureDraft, DevicePostureReview, ResourceDeletionReference } from '@shared/types';
import AppLayout from '@/components/layout/AppLayout';
import { getDevicePosture, patchDevicePosture, reviewDevicePosture } from '@/lib/api';
import { toast } from '@/lib/toast';
import { DetailFields, DetailPanel, SectionEmpty, SectionError, SectionLoading, useDeviceData } from '../../[id]/device-detail-ui';
import { deviceRequestError } from '../../device-display';
import { ProfileDialog, ProfileHeader, ProfilePick, requireProfileData } from '../../profiles/profile-ui';
import { platforms, postureFields, postureTypeLabel } from '../posture-fields';

const textFields = [
  { key: 'name', label: 'Name' }, { key: 'description', label: 'Description' },
  { key: 'schedule', label: 'Check interval' }, { key: 'expiration', label: 'Result expiration' },
] as const;
const referenceLabels: Partial<Record<ResourceDeletionReference['type'], string>> = {
  'access-policy': 'Access policy', 'access-group': 'Access group', 'access-app': 'Access application', 'gateway-rule': 'Gateway rule',
};

export default function PostureDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <AppLayout compactNavigation><PostureDetail key={id} id={id} /></AppLayout>;
}

function PostureDetail({ id }: { id: string }) {
  const { result, reload } = useDeviceData(id, getDevicePosture, 'CloudGate could not load this posture check.');
  const [editing, setEditing] = useState(false);
  const draft = result && 'value' in result ? result.value : undefined;

  return <>
    <ProfileHeader back="/devices/posture" backLabel="Device Posture" title={draft?.rule.name ?? 'Posture check'}
      actions={draft && !editing && <button type="button" className="btn-primary inline-flex items-center gap-2" onClick={() => setEditing(true)}>
        <Pencil aria-hidden className="h-4 w-4" /> Edit check
      </button>}>
      {draft && <>{postureTypeLabel(draft.rule.type)}{draft.rule.enabled === false && ' · Disabled'}</>}
    </ProfileHeader>
    {!result ? <SectionLoading label="Loading posture check" /> : 'error' in result ? <SectionError message={result.error} retry={reload} /> :
      draft && (editing ? <PostureEditor key={draft.revision} draft={draft} onCancel={() => setEditing(false)}
        onReload={() => { setEditing(false); reload(); }} /> : <PostureSettings draft={draft} />)}
  </>;
}

function PostureSettings({ draft }: { draft: DevicePostureDraft }) {
  const { rule } = draft;
  const conditions = postureFields(rule.type, rule.input).filter(field => field.initial !== undefined);
  const targets = (rule.match ?? []).map(({ platform }) => platforms.find(item => item.value === platform)?.label || platform).filter(Boolean);
  return <div className="grid items-start gap-5 xl:grid-cols-2">
    <DetailPanel title="Check details" icon={ShieldCheck}>
      <DetailFields fields={[
        ['Cloudflare ID', <code className="text-xs" key="id">{rule.id}</code>], ['Type', postureTypeLabel(rule.type)],
        ['Check interval', rule.schedule || 'Provider default'], ['Result expiration', rule.expiration || 'Until the next result'],
        ['Operating systems', targets.join(', ') || 'All supported operating systems'], ['Description', rule.description],
      ]} optional />
    </DetailPanel>
    <DetailPanel title="Check conditions" icon={Settings2}>
      {conditions.length ? <DetailFields fields={conditions.map(field => [field.label, formatValue(field.initial)])} /> :
        <SectionEmpty>This check has no additional input settings.</SectionEmpty>}
    </DetailPanel>
  </div>;
}

function PostureEditor({ draft, onCancel, onReload }: { draft: DevicePostureDraft; onCancel: () => void; onReload: () => void }) {
  const { rule } = draft;
  const [text, setText] = useState(() => Object.fromEntries(textFields.map(field => [field.key, rule[field.key] ?? ''])));
  const [targets, setTargets] = useState(() => (rule.match ?? []).flatMap(match => platforms.some(item => item.value === match.platform) && match.platform ? [match.platform] : []));
  const [input, setInput] = useState<Record<string, string>>({});
  const [review, setReview] = useState<{ record: DevicePostureReview; changes: DevicePostureChanges }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const fields = postureFields(rule.type, rule.input);

  async function preview(event: FormEvent) {
    event.preventDefault();
    if (reloadNeeded) return;
    setError('');
    setBusy(true);
    try {
      const changes: DevicePostureChanges = {};
      for (const { key } of textFields) if (text[key] !== (rule[key] ?? '')) changes[key] = text[key];
      const oldTargets = (rule.match ?? []).flatMap(match => match.platform ? [match.platform] : []);
      if (targets.length !== oldTargets.length || targets.some(value => !oldTargets.includes(value))) {
        changes.match = targets.map(platform => ({ platform }));
      }
      const values: [string, unknown][] = [];
      const remove: string[] = [];
      for (const field of fields) {
        if (!Object.hasOwn(input, field.key)) continue;
        const value = input[field.key];
        if (value === '') {
          if (field.initial !== undefined) remove.push(field.key);
        } else {
          values.push([field.key, parseField(field.kind, value, field.label)]);
        }
      }
      if (values.length) changes.input = Object.fromEntries(values);
      if (remove.length) changes.removeInput = remove;
      const { data } = await reviewDevicePosture(rule.id, draft.revision, changes);
      setReview({ record: requireProfileData(data, 'CloudGate could not review the posture check.'), changes });
    } catch (error) {
      setError(deviceRequestError(error, 'CloudGate could not review the posture check.').message);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!review) return;
    setError('');
    setBusy(true);
    try {
      const { data } = await patchDevicePosture(rule.id, draft.revision, review.changes, review.record.confirmation);
      requireProfileData(data, 'CloudGate could not verify the posture check update.');
      toast.success('Posture check updated.');
      onReload();
    } catch (error) {
      const { message, status } = deviceRequestError(error, 'CloudGate could not update the posture check.');
      setReloadNeeded(status === undefined || status >= 500 || status === 409);
      toast.error(message);
      setReview(undefined);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <form onSubmit={preview} className="space-y-5">
      <fieldset disabled={busy} className="grid items-start gap-5 xl:grid-cols-2">
        <DetailPanel title="Check details" icon={ShieldCheck}>
          <div className="space-y-4">
            {textFields.map(({ key, label }) => <label key={key} className="block space-y-1.5 text-sm font-medium text-slate-300">
              {label}
              {key === 'description' ? <textarea className="input-glass w-full" value={text[key]} rows={3} maxLength={4000}
                onChange={event => setText(current => ({ ...current, [key]: event.target.value }))} /> :
                <input className="input-glass w-full" value={text[key]} required={key === 'name'} maxLength={key === 'name' ? 4000 : 100}
                  placeholder={key === 'schedule' ? '5m' : key === 'expiration' ? '1h' : undefined}
                  onChange={event => setText(current => ({ ...current, [key]: event.target.value }))} />}
            </label>)}
            <fieldset className="space-y-2">
              <legend className="pb-2 text-sm font-medium text-slate-300">Operating systems</legend>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {platforms.map(({ value, label }) => <label key={value} className="flex items-center gap-2 text-sm text-slate-300">
                  <input type="checkbox" checked={targets.includes(value)} className="accent-orange-500"
                    onChange={event => setTargets(current => event.target.checked ? [...current, value] : current.filter(item => item !== value))} />
                  {label}
                </label>)}
              </div>
              <p className="text-xs text-slate-400">Leave all unchecked to use the check’s supported operating systems.</p>
            </fieldset>
          </div>
        </DetailPanel>
        <DetailPanel title="Check conditions" icon={Settings2}>
          {fields.length ? <div className="grid gap-4 sm:grid-cols-2">
            {fields.map(field => {
              const value = input[field.key] ?? fieldDraft(field.kind, field.initial);
              return <PostureField key={field.key} field={field} value={value} busy={busy}
                onChange={next => setInput(current => ({ ...current, [field.key]: next }))} />;
            })}
          </div> : <SectionEmpty>This check has no additional input settings.</SectionEmpty>}
        </DetailPanel>
      </fieldset>
      {error && <SectionError message={error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className="btn-ghost">Cancel</button>
        {reloadNeeded ? <button type="button" onClick={onReload} className="btn-primary">Reload from Cloudflare</button> :
          <button type="submit" disabled={busy} className="btn-primary">{busy ? 'Checking policy references…' : 'Review impact'}</button>}
      </div>
    </form>
    {review && <ProfileDialog title="Review posture check impact" busy={busy} onClose={() => setReview(undefined)} footer={<>
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => setReview(undefined)}>Back to edit</button>
      <button type="button" className="btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save posture check'}</button>
    </>}>
      <div className="space-y-4">
        <p className="text-sm font-semibold text-white">{review.record.rule.name}</p>
        {review.record.references.length > 0 ? <>
          <p className="text-sm text-slate-300">This check is used by the resources below. Changing it can change their policy decisions.</p>
          <ul className="divide-y divide-white/10 rounded-lg border border-white/10">
            {review.record.references.map((ref, index) => <li key={`${ref.type}:${ref.zoneId}:${ref.id}:${index}`} className="px-3 py-2 text-sm">
              <p className="wrap-break-word font-semibold text-slate-200">{ref.name}</p>
              <p className="mt-0.5 wrap-break-word text-xs text-slate-400">
                {[referenceLabels[ref.type], ref.zoneName, ref.application, ...(ref.via ?? []).filter(name => name !== rule.name)].filter(Boolean).join(' · ')}
              </p>
            </li>)}
          </ul>
        </> : <p className="text-sm text-slate-300">No Access or Gateway references were found.</p>}
      </div>
    </ProfileDialog>}
  </>;
}

type InputField = ReturnType<typeof postureFields>[number];

function PostureField({ field, value, busy, onChange }: { field: InputField; value: string; busy: boolean; onChange: (next: string) => void }) {
  const id = `posture-input-${field.key}`;
  const shared = { id, value, disabled: busy, className: 'input-glass w-full' };
  const items = field.kind === 'boolean' ? [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] :
    typeof field.kind === 'object' ? field.kind.map(value => ({ value, label: platforms.find(item => item.value === value)?.label ?? value })) : undefined;
  return <div className="space-y-1.5">
    <label htmlFor={id} className="block text-sm font-medium text-slate-300">{field.label}</label>
    {items ? <ProfilePick id={id} value={value} disabled={busy} items={[
      { value: '', label: 'Unset' }, ...items, ...(value && !items.some(item => item.value === value) ? [{ value, label: value }] : []),
    ]} onChange={onChange} /> : field.kind === 'json' ? <textarea {...shared} rows={3} spellCheck={false} placeholder="JSON value"
      onChange={event => onChange(event.target.value)} /> :
      <input {...shared} type={field.kind === 'number' ? 'number' : 'text'} step="any" onChange={event => onChange(event.target.value)} />}
  </div>;
}

function fieldDraft(kind: InputField['kind'], value: unknown) {
  return value === undefined ? '' : kind === 'json' ? JSON.stringify(value, null, 2) : String(value);
}

function parseField(kind: InputField['kind'], value: string, label: string): unknown {
  if (kind === 'boolean') return value === 'true';
  if (kind === 'number') {
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number)) throw new Error(`Enter a number for ${label}.`);
    return number;
  }
  if (kind === 'json') {
    try { return JSON.parse(value); }
    catch { throw new Error(`Enter valid JSON for ${label}.`); }
  }
  return value;
}

function formatValue(value: unknown) {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return <pre className="text-xs wrap-break-word whitespace-pre-wrap">{JSON.stringify(value, null, 2)}</pre>;
  return String(value);
}
