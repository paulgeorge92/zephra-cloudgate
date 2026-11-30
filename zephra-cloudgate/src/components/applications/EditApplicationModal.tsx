'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { isAxiosError } from 'axios';
import { Save } from 'lucide-react';
import { getApplicationAccessOptions, getApplicationPolicyOptions, getTunnels, updateApplication } from '@/lib/api';
import { ApplicationExposureTypeEnum as Exposure, type Application, type ApplicationAccessOption, type ApplicationPolicyOption, type Tunnel, type UpdateApplicationData } from '@shared/types';
import { Modal } from '@/components/ui/Modal';
import { Select, SelectContent, SelectItem, SelectPortal, SelectTrigger } from '@/components/ui/select';
import ApplicationIpOriginFields, { type IpOrigin } from './ApplicationIpOriginFields';

type EditableApplication = Application & { accessName?: string; policy?: Application['policy'] & { name?: string } };
type AccessMode = NonNullable<UpdateApplicationData['accessMode']>;
type SelectOption<T extends string> = { value: T; label: string; disabled?: boolean };

const originTypes: SelectOption<string>[] = [{ value: 'URI', label: 'URI' }, { value: 'IP', label: 'IP address' }];
const exposureTypes: SelectOption<Exposure>[] = [
  { value: Exposure.LOCAL, label: 'Local' },
  { value: Exposure.PUBLIC, label: 'Public' },
  { value: Exposure.PUBLIC_WITH_ACCESS, label: 'Protected' },
  { value: Exposure.WARP, label: 'Private (WARP)' },
];

export default function EditApplicationModal({ app, onClose, onSaved }: { app: EditableApplication; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(app.name);
  const [logoUrl, setLogoUrl] = useState(app.logoUrl || '');
  const [destinationUrl, setDestinationUrl] = useState(app.destinationUrl);
  const [originalIpOrigin] = useState(() => parseIpOrigin(app.destinationUrl));
  const [ipOrigin, setIpOrigin] = useState(originalIpOrigin);
  const [destinationType, setDestinationType] = useState<string>(app.destinationType);
  const [exposure, setExposure] = useState(app.exposureType);
  const previousHosts = app.publicUrl || [];
  const [hostText, setHostText] = useState(previousHosts.join('\n'));
  const originalTunnel = app.tunnelIds?.[0] || app.tunnelId || '';
  const [tunnelId, setTunnelId] = useState(originalTunnel);
  const [accessMode, setAccessMode] = useState<AccessMode>('keep');
  const [linkedId, setLinkedId] = useState(app.accessAppId || '');
  const [policyId, setPolicyId] = useState('keep');
  const [accessDestination, setAccessDestination] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const publicExposure = exposure === Exposure.PUBLIC || exposure === Exposure.PUBLIC_WITH_ACCESS;
  const showTunnel = exposure !== Exposure.LOCAL;
  const tunnels = useOptions(showTunnel, loadTunnels);
  const apps = useOptions(accessMode === 'link', loadApps);
  const policies = useOptions(accessMode === 'configure', loadPolicies);
  const hosts = hostText.split('\n').map(value => value.trim()).filter(Boolean);
  const previousPublic = app.exposureType === Exposure.PUBLIC || app.exposureType === Exposure.PUBLIC_WITH_ACCESS;
  const opensProtectedApp = app.exposureType === Exposure.PUBLIC_WITH_ACCESS && exposure === Exposure.PUBLIC;
  const publicChanged = previousPublic && previousHosts.length > 0 && (
    !publicExposure || tunnelId !== originalTunnel || previousHosts.some(value => !hosts.some(host => normalizeHost(host) === normalizeHost(value))) ||
    opensProtectedApp
  );
  const canSave = !saving && (accessMode !== 'link' || !!linkedId) &&
    (!publicChanged || confirmed) && (!opensProtectedApp || (accessMode === 'configure' && policyId === ''));

  const tunnelOptions = tunnels.items.map(tunnel => ({ value: tunnel.cfTunnelId || tunnel.id, label: tunnel.name }));
  if (originalTunnel && !tunnelOptions.some(option => option.value === originalTunnel)) {
    tunnelOptions.unshift({ value: originalTunnel, label: `Current tunnel (${originalTunnel})` });
  }
  tunnelOptions.unshift({ value: '', label: publicExposure ? 'Select a tunnel' : 'External or existing private routing' });

  const accessModes: SelectOption<AccessMode>[] = [
    { value: 'keep', label: app.accessName ? `Keep ${app.accessName}` : app.accessAppId ? 'Keep current Access app' : 'No Access change' },
    { value: 'link', label: 'Link an existing Access app' },
    { value: 'configure', label: app.accessAppId ? 'Configure the current Access app' : 'Create an Access app' },
  ];
  if (app.accessAppId && exposure !== Exposure.PUBLIC_WITH_ACCESS) {
    accessModes.push({ value: 'unlink', label: 'Unlink and keep the app in Cloudflare' });
  }
  const accessOptions = apps.items.map(option => {
    const disabled = option.linked && option.id !== app.accessAppId;
    return { value: option.id, label: disabled ? `${option.name} (already linked)` : option.name, disabled };
  });
  if (app.accessAppId && !accessOptions.some(option => option.value === app.accessAppId)) {
    accessOptions.unshift({ value: app.accessAppId, label: app.accessName || 'Current Access app', disabled: false });
  }
  const policyOptions = [
    { value: 'keep', label: app.policy?.name ? `Keep existing policies (includes ${app.policy.name})` : app.accessAppId ? 'Keep existing policies' : 'No policy selected' },
    ...(exposure === Exposure.PUBLIC_WITH_ACCESS ? [] : [{ value: '', label: 'Clear policies' }]),
    ...policies.items.map(policy => ({ value: policy.id, label: `${policy.name} (${policy.decision})` })),
  ];

  function changeExposure(value: Exposure) {
    setExposure(value);
    setConfirmed(false);
    if (value === Exposure.PUBLIC_WITH_ACCESS) {
      if (accessMode === 'unlink') setAccessMode('keep');
      if (policyId === '') setPolicyId('keep');
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    setError('');
    let submittedOrigin = destinationUrl;
    if (destinationType === 'IP') {
      submittedOrigin = app.destinationUrl;
      const { protocol, address, port } = ipOrigin;
      if (app.destinationType !== 'IP' || protocol !== originalIpOrigin.protocol ||
          address !== originalIpOrigin.address || port !== originalIpOrigin.port) {
        const ip = address.trim();
        const portNumber = Number(port);
        if (!ip || !Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
          setError('Enter an IP address and a port between 1 and 65535.');
          return;
        }
        const host = ip.includes(':') && !ip.startsWith('[') ? `[${ip}]` : ip;
        submittedOrigin = `${protocol}${host}:${portNumber}`;
      }
    }
    setSaving(true);
    try {
      const data: UpdateApplicationData = {
        name, expectedUpdatedAt: app.updatedAt, exposureType: exposure, accessMode, confirmRoutingChange: confirmed,
      };
      if (logoUrl !== (app.logoUrl || '')) data.logoUrl = logoUrl;
      if (submittedOrigin !== app.destinationUrl) data.destinationUrl = submittedOrigin;
      if (destinationType !== app.destinationType && (destinationType === 'URI' || destinationType === 'IP')) data.destinationType = destinationType;
      if (publicExposure && hostText !== previousHosts.join('\n')) data.publicUrl = hosts;
      if (showTunnel && tunnelId !== originalTunnel) data.tunnelId = tunnelId;
      if (accessMode === 'link') data.accessAppId = linkedId;
      if (accessMode === 'configure') {
        if (accessDestination.trim()) data.accessDestination = accessDestination.trim();
        if (policyId !== 'keep') data.policy = policyId ? { type: 'RESTRICTED', policyId } : { type: 'OPEN' };
      }
      const response = await updateApplication(app.id, data);
      if (!response.data.success || !response.data.result) throw new Error('Update failed');
      onSaved();
    } catch (error) {
      setError(isAxiosError<{ message?: string }>(error) ? error.response?.data?.message || 'Could not save the application.' : 'Could not save the application.');
    } finally { setSaving(false); }
  }

  return (
    <Modal isOpen title="Edit Application" maxWidth="xl" onClose={() => { if (!saving) onClose(); }} footer={
      <div className="flex justify-end gap-3">
        <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="submit" form="edit-application-form" className="btn-orange disabled:opacity-50" disabled={!canSave}>
          <Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
    }>
      <form id="edit-application-form" onSubmit={save} className="max-h-[58vh] overflow-y-auto pr-1">
        <fieldset disabled={saving} className="space-y-4">
          {error && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-400/10 p-3 text-sm text-red-300">{error}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm text-slate-200">Application name<input required className="input-glass mt-1" value={name} onChange={e => setName(e.target.value)} /></label>
            <label className="text-sm text-slate-200">Logo URL (optional)<input className="input-glass mt-1" value={logoUrl} onChange={e => setLogoUrl(e.target.value)} /></label>
            <EditSelect label="Origin type" value={destinationType} onChange={setDestinationType} disabled={saving}
              options={withCurrentOption(originTypes, app.destinationType, 'Imported origin')} />
            <EditSelect label="Exposure" value={exposure} onChange={changeExposure} disabled={saving}
              options={withCurrentOption(exposureTypes, app.exposureType, 'Imported exposure')} />
          </div>
          {destinationType === 'IP' ? (
            <fieldset className="min-w-0">
              <legend className="mb-1 text-sm text-slate-200">Origin</legend>
              <ApplicationIpOriginFields value={ipOrigin} onChange={setIpOrigin} disabled={saving} popupClassName="z-[60]" />
            </fieldset>
          ) : (
            <label className="block text-sm text-slate-200">Origin URL<input className="input-glass mt-1 font-mono" value={destinationUrl} onChange={e => setDestinationUrl(e.target.value)} placeholder="http://server:8080" /></label>
          )}
          {publicExposure && <label className="block text-sm text-slate-200">Public hostnames <span className="text-slate-400">(one per line)</span><textarea rows={3} className="input-glass mt-1 font-mono" value={hostText} onChange={e => { setHostText(e.target.value); setConfirmed(false); }} /></label>}
          {showTunnel && <div>
            <EditSelect label="Cloudflare tunnel" value={tunnelId} options={tunnelOptions} disabled={saving}
              onChange={value => { setTunnelId(value); setConfirmed(false); }} />
            <OptionsStatus options={tunnels} label="tunnels" />
            {exposure === Exposure.WARP && <p className="mt-1 text-xs text-slate-400">Use a tunnel or connector that already routes this private destination.</p>}
          </div>}
          <div className="space-y-2 border-t border-white/10 pt-4">
            <EditSelect label="Cloudflare Access" value={accessMode} options={accessModes} onChange={setAccessMode} disabled={saving} />
            {opensProtectedApp && <p className="text-sm text-amber-200">To make this app public, configure its Access app and select Clear policies.</p>}
            {accessMode === 'link' && <div>
              <EditSelect label="Existing Access app" value={linkedId || null} options={accessOptions} onChange={setLinkedId}
                disabled={saving} required placeholder="Select an Access app" />
              <OptionsStatus options={apps} label="Access apps" />
            </div>}
            {accessMode === 'configure' && <div className="space-y-2">
              <EditSelect label="Reusable Access policy" value={policyId} options={policyOptions} onChange={setPolicyId} disabled={saving} />
              <OptionsStatus options={policies} label="Access policies" />
              {!publicExposure && <label className="block text-sm text-slate-200">Private Access destination (optional)<input className="input-glass mt-1" value={accessDestination} onChange={e => setAccessDestination(e.target.value)} placeholder="Use the existing destination or app origin" /></label>}
            </div>}
          </div>
          {publicChanged && <label className="flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-100">
            <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} className="mt-1" />
            Confirm changes to the current DNS, tunnel routing, or Access protection. Existing URLs may be interrupted while Cloudflare applies the changes.
          </label>}
        </fieldset>
      </form>
    </Modal>
  );
}

function parseIpOrigin(origin: string): IpOrigin {
  // Read the stored port directly because URL.port omits explicit default ports.
  const match = /^(?:([a-z][a-z\d+.-]*:\/\/))?(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?(?:[/?#]|$)/i.exec(origin.trim());
  const protocol = match?.[1]?.toLowerCase() || 'http://';
  const host = match?.[2] || '';
  if (!host.startsWith('[') && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return { protocol, address: '', port: '' };
  }
  const defaultPorts: Record<string, string> = { 'http://': '80', 'https://': '443', 'ssh://': '22', 'rdp://': '3389', 'smb://': '445' };
  return { protocol, address: host.replace(/^\[|\]$/g, ''), port: match?.[3] || defaultPorts[protocol] || '' };
}

function withCurrentOption<T extends string>(options: SelectOption<T>[], value: T, label: string) {
  return options.some(option => option.value === value) ? options : [...options, { value, label }];
}

function EditSelect<T extends string>({ label, value, options, onChange, disabled, required, placeholder }: {
  label: string;
  value: T | null;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  disabled: boolean;
  required?: boolean;
  placeholder?: string;
}) {
  const labelId = useId();
  return (
    <div className="min-w-0">
      <span id={labelId} className="block text-sm text-slate-200">{label}</span>
      <Select items={options} value={value} disabled={disabled} required={required} onValueChange={next => {
        if (next !== null) onChange(next);
      }}>
        <SelectTrigger aria-labelledby={labelId} placeholder={placeholder} className="mt-1 w-full" />
        <SelectPortal>
          <SelectContent className="z-[60]">
            {options.map(option => <SelectItem key={option.value} value={option.value} disabled={option.disabled}>{option.label}</SelectItem>)}
          </SelectContent>
        </SelectPortal>
      </Select>
    </div>
  );
}

function useOptions<T>(active: boolean, load: () => Promise<T[]>) {
  const [state, setState] = useState<{ items: T[]; error?: boolean; loaded?: boolean }>({ items: [] });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active) return;
    let current = true;
    load().then(items => { if (current) setState({ items, loaded: true }); }).catch(() => {
      if (current) setState({ items: [], error: true });
    });
    return () => { current = false; };
  }, [active, attempt, load]);
  return { ...state, retry: () => { setState({ items: [] }); setAttempt(count => count + 1); } };
}

function OptionsStatus({ options, label }: { options: { loaded?: boolean; error?: boolean; retry: () => void }; label: string }) {
  if (options.error) return <p className="mt-1 text-sm text-amber-300">Could not load Cloudflare {label}. <button type="button" onClick={options.retry} className="underline">Retry</button></p>;
  if (!options.loaded) return <p role="status" className="mt-1 text-xs text-slate-400">Loading {label}…</p>;
  return null;
}

async function loadTunnels(): Promise<Tunnel[]> {
  const { data } = await getTunnels(1, 100);
  const tunnels = new Map(requireOptions(data).map(tunnel => [tunnel.id, tunnel]));
  for (let page = 2; page <= (data.result_info?.total_pages ?? 1); page++) {
    const next = requireOptions((await getTunnels(page, 100)).data);
    for (const tunnel of next) tunnels.set(tunnel.id, tunnel);
  }
  return [...tunnels.values()];
}
async function loadApps(): Promise<ApplicationAccessOption[]> { return requireOptions((await getApplicationAccessOptions()).data); }
async function loadPolicies(): Promise<ApplicationPolicyOption[]> { return requireOptions((await getApplicationPolicyOptions()).data); }

function requireOptions<T>(data: { success: boolean; result?: T[] | null }): T[] {
  if (!data.success || !data.result) throw new Error('Options unavailable');
  return data.result;
}

function normalizeHost(value: string) {
  return value.trim().replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0].replace(/\.$/, '').toLowerCase();
}
