'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { isAxiosError } from 'axios';
import { Save } from 'lucide-react';
import { getApplicationAccessOptions, getTunnels, updateApplication } from '@/lib/api';
import type { ApplicationLoginMethods, ApplicationPolicySet } from '@shared/types';
import ApplicationPolicyFields, { policyCount } from './ApplicationPolicyFields';
import ApplicationLoginMethodFields, { loginMethodSelectionValid } from './ApplicationLoginMethodFields';
import { ApplicationExposureTypeEnum as Exposure, type Application, type ApplicationAccessOption, type Tunnel, type UpdateApplicationData } from '@shared/types';
import { Modal } from '@/components/ui/Modal';
import { Select, SelectContent, SelectItem, SelectPortal, SelectTrigger } from '@/components/ui/select';
import ApplicationIpOriginFields, { type IpOrigin } from './ApplicationIpOriginFields';
import ApplicationPublicHostnames, { createPublicHostnameRow, getPublicHostnameValue, usePublicHostnameZones } from './ApplicationPublicHostnames';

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

export default function EditApplicationModal({ app, onClose, onSaved, onSaveFailed }: {
  app: EditableApplication; onClose: () => void; onSaved: () => void; onSaveFailed?: () => void;
}) {
  const [name, setName] = useState(app.name);
  const [logoUrl, setLogoUrl] = useState(app.logoUrl || '');
  const [destinationUrl, setDestinationUrl] = useState(app.destinationUrl);
  const [originalIpOrigin] = useState(() => parseIpOrigin(app.destinationUrl));
  const [ipOrigin, setIpOrigin] = useState(originalIpOrigin);
  const [destinationType, setDestinationType] = useState<string>(app.destinationType);
  const [exposure, setExposure] = useState(app.exposureType);
  const previousHosts = app.publicUrl || [];
  const [hostnameRows, setHostnameRows] = useState(() => previousHosts.length
    ? previousHosts.map(createPublicHostnameRow)
    : [createPublicHostnameRow()]);
  const originalTunnel = app.tunnelIds?.[0] || app.tunnelId || '';
  const [tunnelId, setTunnelId] = useState(originalTunnel);
  const [accessMode, setAccessMode] = useState<AccessMode>('keep');
  const [linkedId, setLinkedId] = useState(app.accessAppId || '');
  const [clearPolicies, setClearPolicies] = useState(false);
  const [policySet, setPolicySet] = useState<ApplicationPolicySet>();
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [loginMethods, setLoginMethods] = useState<ApplicationLoginMethods>();
  const [accessDestination, setAccessDestination] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const publicExposure = exposure === Exposure.PUBLIC || exposure === Exposure.PUBLIC_WITH_ACCESS;
  const warp = exposure === Exposure.WARP;
  const configuredAccessApp = warp && app.exposureType !== Exposure.WARP ? undefined : app.accessAppId;
  const zoneOptions = usePublicHostnameZones(publicExposure);
  const showTunnel = exposure !== Exposure.LOCAL;
  const tunnels = useOptions(showTunnel, loadTunnels);
  const apps = useOptions(accessMode === 'link', loadApps);
  const hostValues = hostnameRows.map(getPublicHostnameValue);
  const hosts = hostValues.filter(Boolean);
  const hostnamesUpdated = hosts.join('\n') !== previousHosts.join('\n');
  const previousPublic = app.exposureType === Exposure.PUBLIC || app.exposureType === Exposure.PUBLIC_WITH_ACCESS;
  const incompleteHosts = publicExposure && hostValues.some(value => !value) &&
    (!previousPublic || hostnamesUpdated || hostnameRows.length > 1 || hostnameRows.some(row => row.subdomain.trim() || row.zone));
  const opensProtectedApp = app.exposureType === Exposure.PUBLIC_WITH_ACCESS && exposure === Exposure.PUBLIC;
  const publicChanged = previousPublic && previousHosts.length > 0 && (
    !publicExposure || tunnelId !== originalTunnel || previousHosts.some(value => !hosts.some(host => normalizeHost(host) === normalizeHost(value))) ||
    opensProtectedApp
  );
  const canSave = !saving && !editingPolicy && !incompleteHosts && loginMethodSelectionValid(loginMethods) && (accessMode !== 'link' || !!linkedId) &&
    (!publicChanged || confirmed) && (!opensProtectedApp || (accessMode === 'configure' && clearPolicies)) &&
    (!(warp || exposure === Exposure.PUBLIC_WITH_ACCESS) || (!policySet && !!configuredAccessApp) ||
      (accessMode === 'link' && !policySet) || policyCount(policySet) > 0 || (warp && accessMode === 'keep'));
  const loginAccessId = accessMode === 'link' ? linkedId : configuredAccessApp;
  const showLoginMethods = !opensProtectedApp && accessMode !== 'unlink' &&
    (!!loginAccessId || (accessMode === 'configure' && exposure !== Exposure.PUBLIC));
  const showPolicies = exposure !== Exposure.PUBLIC && (accessMode === 'configure' || (accessMode === 'link' && !!linkedId));

  const tunnelOptions = tunnels.items.map(tunnel => ({ value: tunnel.cfTunnelId || tunnel.id, label: tunnel.name }));
  if (originalTunnel && !tunnelOptions.some(option => option.value === originalTunnel)) {
    tunnelOptions.unshift({ value: originalTunnel, label: `Current tunnel (${originalTunnel})` });
  }
  tunnelOptions.unshift({ value: '', label: 'Select a tunnel' });

  const accessModes: SelectOption<AccessMode>[] = [
    { value: 'keep', label: configuredAccessApp ? app.accessName ? `Keep ${app.accessName}` : 'Keep current Access app' : warp ? 'WARP route only' : 'No Access change' },
    { value: 'link', label: 'Link an existing Access app' },
    { value: 'configure', label: configuredAccessApp ? 'Configure the current Access app' : warp ? 'Add a reusable Access policy' : 'Create an Access app' },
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
  function changeExposure(value: Exposure) {
    setExposure(value);
    setLoginMethods(undefined);
    setPolicySet(undefined);
    setEditingPolicy(false);
    setClearPolicies(false);
    setConfirmed(false);
    if (value === Exposure.PUBLIC_WITH_ACCESS) {
      if (accessMode === 'unlink') setAccessMode('keep');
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
      if (publicExposure && hostnamesUpdated) data.publicUrl = hosts;
      if (showTunnel && tunnelId !== originalTunnel) data.tunnelId = tunnelId;
      if (accessMode === 'link') data.accessAppId = linkedId;
      if (showLoginMethods && loginMethods) data.loginMethods = loginMethods;
      if (accessMode === 'configure') {
        if (!warp && accessDestination.trim()) data.accessDestination = accessDestination.trim();
        if (clearPolicies && opensProtectedApp) data.policy = { type: 'OPEN' };
      }
      if (showPolicies && policySet) data.policySet = policySet;
      const response = await updateApplication(app.id, data);
      if (!response.data.success || !response.data.result) throw new Error('Update failed');
      onSaved();
    } catch (error) {
      setError(isAxiosError<{ message?: string }>(error) ? error.response?.data?.message || 'Could not save the application.' : 'Could not save the application.');
      onSaveFailed?.();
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
          {publicExposure && <div>
            <ApplicationPublicHostnames rows={hostnameRows} zoneOptions={zoneOptions} disabled={saving} popupClassName="z-[60]"
              onChange={rows => { setHostnameRows(rows); setConfirmed(false); }} />
            {incompleteHosts && <p className="mt-2 text-xs text-amber-200">Enter a subdomain and select a zone for each new or edited URL.</p>}
          </div>}
          {showTunnel && <div>
            <EditSelect label="Cloudflare tunnel" value={tunnelId} options={tunnelOptions} disabled={saving}
              onChange={value => { setTunnelId(value); setConfirmed(false); }} />
            <OptionsStatus options={tunnels} label="tunnels" />
            {warp && <p className="mt-1 text-xs text-slate-400">CloudGate creates or reuses a private route for this origin. Cloudflare One Client must send the traffic through WARP.</p>}
          </div>}
          <div className="space-y-2 border-t border-white/10 pt-4">
            <EditSelect label="Cloudflare Access" value={accessMode} options={accessModes} onChange={mode => {
              setAccessMode(mode);
              setLoginMethods(undefined);
              setPolicySet(undefined);
              setEditingPolicy(false);
              setClearPolicies(false);
            }} disabled={saving} />
            {opensProtectedApp && accessMode === 'configure' && <label className="flex gap-2 text-sm text-amber-200">
              <input type="checkbox" checked={clearPolicies} onChange={event => setClearPolicies(event.target.checked)} />
              Clear the current Access policies to make this app public.
            </label>}
            {accessMode === 'link' && <div>
              <EditSelect label="Existing Access app" value={linkedId || null} options={accessOptions} onChange={id => {
                setLinkedId(id);
                setLoginMethods(undefined);
                setPolicySet(undefined);
                setEditingPolicy(false);
              }}
                disabled={saving} required placeholder="Select an Access app" />
              <OptionsStatus options={apps} label="Access apps" />
            </div>}
            {showPolicies && accessMode === 'link' && <ApplicationPolicyFields key={'policies-' + linkedId} accessAppId={linkedId}
              value={policySet} onChange={setPolicySet} onEditing={setEditingPolicy} />}
            {showLoginMethods && <ApplicationLoginMethodFields key={'login-' + (loginAccessId || 'new')} accessAppId={loginAccessId || undefined}
              value={loginMethods} onChange={setLoginMethods} />}
            {accessMode === 'configure' && <div className="space-y-2">
              {showPolicies && <ApplicationPolicyFields key={loginAccessId || 'new'} accessAppId={loginAccessId || undefined}
                value={policySet} onChange={setPolicySet} onEditing={setEditingPolicy} />}
              {!publicExposure && !warp && <label className="block text-sm text-slate-200">Private Access destination (optional)<input className="input-glass mt-1" value={accessDestination} onChange={e => setAccessDestination(e.target.value)} placeholder="Use the existing destination or app origin" /></label>}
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

function requireOptions<T>(data: { success: boolean; result?: T[] | null }): T[] {
  if (!data.success || !data.result) throw new Error('Options unavailable');
  return data.result;
}

function normalizeHost(value: string) {
  return value.trim().replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0].replace(/\.$/, '').toLowerCase();
}
