'use client';

import { useState, useEffect } from 'react';
import { X, Globe, Lock, Server, ShieldCheck, ChevronRight, ChevronLeft, Rocket, Save } from 'lucide-react';
import { createApplication, getApplicationAccessOptions, getApplicationPolicyOptions, getTunnels } from '@/lib/api';
import { isAxiosError } from 'axios';
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectPortal,
} from '../ui/select';

import { Modal } from '../ui/Modal';
import { AlertTriangle } from 'lucide-react';
import { Tunnel, ApplicationPolicy, ApplicationAccessOption, ApplicationLoginMethods, ApplicationPolicyOption, CreateApplicationData } from '@shared/types';
import { ApplicationExposureTypeEnum } from '@shared/types'
import Link from 'next/link';
import ApplicationIpOriginFields, { type IpOrigin } from './ApplicationIpOriginFields';
import ApplicationPublicHostnames, { createPublicHostnameRow, getPublicHostnameValue, usePublicHostnameZones } from './ApplicationPublicHostnames';
import ApplicationLoginMethodFields, { loginMethodSelectionValid } from './ApplicationLoginMethodFields';

const STEPS = ['1. Define App', '2. Exposure & Domain', '3. Policy', '4. Tunnel'];

export default function AddApplicationModal({
  onClose,
  onCreated,
  initialTunnelId
}: {
  onClose: () => void;
  onCreated: () => void;
  initialTunnelId?: string;
}) {
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [tunnels, setTunnels] = useState<Tunnel[]>([]);

  // Form state
  const [name, setName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [destType, setDestType] = useState<'URI' | 'IP'>('URI');
  const [destUri, setDestUri] = useState('');
  const [ipOrigin, setIpOrigin] = useState<IpOrigin>({ protocol: 'http://', address: '', port: '' });
  const [exposureType, setExposureType] = useState<ApplicationExposureTypeEnum>(initialTunnelId
    ? ApplicationExposureTypeEnum.PUBLIC : ApplicationExposureTypeEnum.LOCAL);
  const [publicUrlConfigs, setPublicUrlConfigs] = useState(() => [createPublicHostnameRow()]);
  const [selectedTunnel, setSelectedTunnel] = useState(initialTunnelId || '');
  const [policyType, setPolicyType] = useState<'OPEN' | 'RESTRICTED'>('OPEN');
  const [selectedPolicy, setSelectedPolicy] = useState<string>('');
  const [loginMethods, setLoginMethods] = useState<ApplicationLoginMethods>();
  const [policies, setPolicies] = useState<ApplicationPolicyOption[]>([]);
  const [policiesLoading, setPoliciesLoading] = useState(false);
  const [policyError, setPolicyError] = useState('');
  const [accessMode, setAccessMode] = useState<'none' | 'existing' | 'new'>('none');
  const [accessDestination, setAccessDestination] = useState('');
  const [accessAppId, setAccessAppId] = useState('');
  const [accessOptions, setAccessOptions] = useState<ApplicationAccessOption[]>([]);
  const [accessLoading, setAccessLoading] = useState(false);
  const [accessError, setAccessError] = useState('');
  // Error modal state
  const [errorModalOpen, setErrorModalOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');



  const isLocal = exposureType === ApplicationExposureTypeEnum.LOCAL;
  const isProtected = exposureType === ApplicationExposureTypeEnum.PUBLIC_WITH_ACCESS;
  const isWarp = exposureType === ApplicationExposureTypeEnum.WARP;
  const isPublic = !isLocal && !isWarp;
  const reusablePolicy = policies.find(policy => policy.id === selectedPolicy);
  const policyReady = !!reusablePolicy && !policiesLoading && !policyError;
  const requiresPolicy = isProtected || (isWarp && policyType === 'RESTRICTED');
  const zoneOptions = usePublicHostnameZones(step > 0 && isPublic);
  const needsPublishingOptions = step > 0 && !isLocal;
  useEffect(() => {
    if (!needsPublishingOptions) return;
    let active = true;
    getTunnels().then(({ data }) => {
      if (active) setTunnels(data.result || []);
    }).catch(() => {
      if (active) setTunnels([]);
    });
    return () => { active = false; };
  }, [needsPublishingOptions]);

  const { protocol, port } = ipOrigin;
  const originIp = ipOrigin.address.trim();
  const ipHost = originIp.includes(':') && !originIp.startsWith('[') ? `[${originIp}]` : originIp;
  const destinationUrl = destType === 'URI' ? destUri.trim() : `${protocol}${ipHost}:${port}`;
  const publicUrls = isPublic ? publicUrlConfigs.map(getPublicHostnameValue).filter(Boolean) : [];
  const primaryZoneId = zoneOptions.zones.find(zone => zone.name.toLowerCase() === publicUrlConfigs[0]?.zone)?.id;

  async function loadAccessOptions() {
    setAccessLoading(true);
    setAccessError('');
    try {
      const { data } = await getApplicationAccessOptions();
      if (!data.success || !data.result) throw new Error('Missing Access options');
      setAccessOptions(data.result);
      setAccessAppId(current => data.result?.some(option => option.id === current && !option.linked) ? current : '');
    } catch {
      setAccessOptions([]);
      setAccessAppId('');
      setAccessError('Could not load Access applications from Cloudflare. Try again.');
    } finally {
      setAccessLoading(false);
    }
  }

  async function loadPolicyOptions() {
    setPoliciesLoading(true);
    setPolicyError('');
    try {
      const { data } = await getApplicationPolicyOptions();
      if (!data.success || !data.result) throw new Error('Missing policy options');
      setPolicies(data.result);
      setSelectedPolicy(current => data.result?.some(policy => policy.id === current) ? current : '');
    } catch {
      setPolicies([]);
      setSelectedPolicy('');
      setPolicyError('Could not load reusable Access policies from Cloudflare. Try again.');
    } finally {
      setPoliciesLoading(false);
    }
  }

  async function handleSubmit() {
    if (!loginMethodSelectionValid(loginMethods)) return;
    if (!isLocal && !selectedTunnel) {
      setErrorMessage('Please select a tunnel to route traffic');
      setErrorModalOpen(true);
      return;
    }
    if (requiresPolicy && !policyReady) {
      setStep(2);
      return;
    }
    setLoading(true);
    try {
      if (isLocal) {
        const application: CreateApplicationData = { name, logoUrl, destinationUrl, destinationType: destType, exposureType };
        if (accessMode !== 'none' && loginMethods) application.loginMethods = loginMethods;
        if (accessMode === 'existing') application.accessAppId = accessAppId;
        if (accessMode === 'new') {
          application.createAccess = true;
          application.accessDestination = accessDestination.trim() || undefined;
          if (selectedPolicy) application.policy = { type: 'RESTRICTED', policyId: selectedPolicy };
        }
        await createApplication(application);
        onCreated();
        return;
      }
      const policy: ApplicationPolicy | undefined = requiresPolicy
        ? { type: 'RESTRICTED', policyId: selectedPolicy } : undefined;

      const applicationData: CreateApplicationData = {
        name,
        logoUrl,
        destinationUrl,
        destinationType: destType,
        exposureType,
        publicUrl: publicUrls,
        tunnelId: selectedTunnel || undefined,
        policy,
        loginMethods: requiresPolicy ? loginMethods : undefined,
        zoneId: primaryZoneId
      };

      await createApplication(applicationData);
      onCreated();
    } catch (error) {
      const detail = isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : undefined;
      setErrorMessage(detail || 'Error creating application');
      setErrorModalOpen(true);
    } finally {
      setLoading(false);
    }
  }

  function nextStep() {
    const currentStep = step;
    switch (currentStep) {
      case 0:
        if (!name.trim() || (destType === 'URI' && !destUri.trim()) || (destType === 'IP' && (!originIp || !port))) {
          setErrorMessage('Please fill in all required fields');
          setErrorModalOpen(true);
          return;
        }
        break;
      case 1:
        if (isPublic && publicUrlConfigs.some(row => !getPublicHostnameValue(row))) {
          setErrorMessage('Please fill in all required fields');
          setErrorModalOpen(true);
          return;
        }
        if (isPublic && new Set(publicUrls).size !== publicUrls.length) {
          setErrorMessage('Duplicate public URLs are not allowed');
          setErrorModalOpen(true);
          return;
        }
        break;
      case 2:
        if (requiresPolicy && !policyReady) {
          setErrorMessage('Select a Cloudflare Access policy to continue.');
          setErrorModalOpen(true);
          return;
        }
        break;
      case 3:
        if (!selectedTunnel) {
          setErrorMessage('Please select a tunnel to route traffic');
          setErrorModalOpen(true);
          return;
        }
        break;
    }

    if (exposureType === ApplicationExposureTypeEnum.PUBLIC && currentStep === 1) {
      setStep(3); // Skip exposure & domain step if it's public
    } else {
      if (!isLocal && currentStep === 1) void loadPolicyOptions();
      setStep(s => s + 1);
    }
  }

  function prevStep() {
    const currentStep = step;
    if (exposureType === ApplicationExposureTypeEnum.PUBLIC && currentStep === 3) {
      setStep(1); // Skip back to exposure & domain step if it's public
    } else {
      if (requiresPolicy && currentStep === 3) void loadPolicyOptions();
      setStep(s => s - 1);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-2xl max-h-[90vh] glass-panel overflow-hidden flex flex-col shadow-2xl">
        {/* Header */}
        <div className="p-6 border-b border-white/10 flex justify-between items-center">
          <h2 className="text-xl font-bold text-white">Add Application</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-white transition-colors"><X className="w-5 h-5" /></button>
        </div>

        {/* Step tabs */}
        <div className="bg-black/20 px-6 py-3 border-b border-white/5 flex gap-2 text-sm text-slate-500 font-medium overflow-x-auto">
          {(isLocal ? STEPS.slice(0, 2) : STEPS).map((s, i) => (
            <div key={s} className={`pb-1 px-2 whitespace-nowrap border-b-2 transition-all ${i === step ? 'text-[#f38020] border-[#f38020]' : i < step ? 'text-white/50 border-transparent' : 'border-transparent'}`}>
              {s}
            </div>
          ))}
        </div>

        {/* Content */}
        <div className="p-8 flex-1 min-h-[400px] overflow-y-auto">
          {/* Step 1: Define App */}
          {step === 0 && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">App Name</label>
                  <input type="text" placeholder="e.g. Nextcloud" value={name} onChange={e => setName(e.target.value)} className="input-glass" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">Logo URL (optional)</label>
                  <input type="text" placeholder="https://..." value={logoUrl} onChange={e => setLogoUrl(e.target.value)} className="input-glass" />
                </div>
              </div>
              <div className="border border-white/10 rounded-xl p-5 bg-white/[0.02]">
                <div className="flex justify-between items-center mb-4">
                  <label className="text-sm font-medium text-white">Destination Type</label>
                  <div className="flex bg-black/30 p-1 rounded-lg gap-1">
                    {(['URI', 'IP'] as const).map(t => (
                      <button key={t} onClick={() => setDestType(t)}
                        className={`px-3 py-1 text-xs rounded-md font-medium transition-all ${destType === t ? 'bg-[#f38020] text-black' : 'text-slate-400 hover:text-white'}`}>
                        {t === 'URI' ? 'URI Route' : 'IP Address'}
                      </button>
                    ))}
                  </div>
                </div>
                {destType === 'URI' ? (
                  <input type="text" placeholder="http://localhost:8080" value={destUri}
                    onChange={e => setDestUri(e.target.value)} className="input-glass font-mono text-sm" />
                ) : (
                  <ApplicationIpOriginFields value={ipOrigin} onChange={setIpOrigin} />
                )}
              </div>
            </div>
          )}

          {/* Step 2: Exposure */}
          {step === 1 && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {([
                  { value: ApplicationExposureTypeEnum.LOCAL, icon: Server, label: 'Local', desc: 'Save in CloudGate' },
                  { value: ApplicationExposureTypeEnum.PUBLIC, icon: Globe, label: 'Public', desc: 'Anyone can access' },
                  { value: ApplicationExposureTypeEnum.PUBLIC_WITH_ACCESS, icon: ShieldCheck, label: 'Protected', desc: 'Cloudflare Access required' },
                  { value: ApplicationExposureTypeEnum.WARP, icon: Lock, label: 'Private (WARP)', desc: 'Members with WARP only' },
                ] as const).map(opt => (
                  <label key={opt.value} className="cursor-pointer">
                    <input type="radio" className="sr-only" checked={exposureType === opt.value} onChange={() => {
                      setExposureType(opt.value);
                      setLoginMethods(undefined);
                    }} />
                    <div className={`rounded-xl p-4 border transition-all h-full ${exposureType === opt.value ? 'border-[#f38020]/50 bg-[#f38020]/10' : 'border-white/10 bg-white/[0.02] hover:bg-white/5'}`}>
                      <opt.icon className={`w-6 h-6 mb-2 ${exposureType === opt.value ? 'text-[#f38020]' : 'text-slate-400'}`} />
                      <span className="block text-sm font-semibold text-white mb-0.5">{opt.label}</span>
                      <span className="block text-xs text-slate-400 leading-snug">{opt.desc}</span>
                    </div>
                  </label>
                ))}
              </div>

              {isLocal && (
                <div className="space-y-3 border-t border-white/10 pt-6">
                  <fieldset disabled={loading} className="flex flex-wrap gap-3">
                    <legend className="mb-2 text-sm font-semibold text-white">Cloudflare Access</legend>
                    {([
                      ['none', 'No Access app'], ['existing', 'Link existing app'], ['new', 'Create Access app'],
                    ] as const).map(([mode, label]) => (
                      <label key={mode} className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-sm text-slate-200">
                        <input type="radio" name="local-access-mode" checked={mode === accessMode} onChange={() => {
                          setAccessMode(mode);
                          setLoginMethods(undefined);
                          if (mode === 'existing') void loadAccessOptions();
                          if (mode === 'new') void loadPolicyOptions();
                        }} className="accent-[#f38020]" />
                        {label}
                      </label>
                    ))}
                  </fieldset>
                  {accessMode === 'existing' && (accessLoading ? <p role="status" className="text-sm text-slate-400">Loading Access applications…</p> : accessError ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <p role="alert" className="text-sm text-red-400">{accessError}</p>
                      <button type="button" onClick={loadAccessOptions} className="btn-ghost text-sm">Retry</button>
                    </div>
                  ) : accessOptions.length ? (
                    <Select value={accessAppId} onValueChange={value => {
                      setAccessAppId(value ?? '');
                      setLoginMethods(undefined);
                    }}>
                      <SelectTrigger aria-label="Cloudflare Access application" placeholder="Select Access application…" className="w-full" />
                      <SelectPortal>
                        <SelectContent>{accessOptions.map(option => <SelectItem key={option.id} value={option.id} disabled={option.linked}>
                          {option.name}{option.linked ? ' (already linked)' : ''}
                        </SelectItem>)}</SelectContent>
                      </SelectPortal>
                    </Select>
                  ) : <p className="text-sm text-slate-400">No existing Access applications were found in Cloudflare.</p>)}
                  {accessMode === 'new' && (
                    <div className="space-y-3">
                      <label className="block text-sm text-slate-200">
                        Private destination override (optional)
                        <input type="text" value={accessDestination} onChange={event => setAccessDestination(event.target.value)}
                          placeholder={destinationUrl || 'https://wiki.internal:443'} disabled={loading} className="input-glass mt-1 font-mono" />
                      </label>
                      <p className="text-xs text-slate-400">Cloudflare uses the app origin by default. For localhost, sockets, or HTTP hostnames, enter a routed private IP or HTTPS hostname instead.</p>
                      {policiesLoading ? <p role="status" className="text-sm text-slate-400">Loading Access policies…</p> : policyError ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <p role="alert" className="text-sm text-red-400">{policyError}</p>
                          <button type="button" onClick={loadPolicyOptions} className="btn-ghost text-sm">Retry</button>
                        </div>
                      ) : (
                        <Select value={selectedPolicy || 'none'} onValueChange={value => setSelectedPolicy(value === 'none' ? '' : value ?? '')}>
                          <SelectTrigger aria-label="Cloudflare Access policy" className="w-full" />
                          <SelectPortal>
                            <SelectContent>
                              <SelectItem value="none">No policy selected</SelectItem>
                              {policies.map(policy => <SelectItem key={policy.id} value={policy.id}>{policy.name} ({policy.decision})</SelectItem>)}
                            </SelectContent>
                          </SelectPortal>
                        </Select>
                      )}
                      {!selectedPolicy && <p className="text-xs text-slate-400">Select a reusable policy to grant access now, or configure one later in Cloudflare.</p>}
                    </div>
                  )}
                  {(accessMode === 'new' || (accessMode === 'existing' && accessAppId)) &&
                    <ApplicationLoginMethodFields key={accessMode === 'existing' ? accessAppId : 'new'}
                      accessAppId={accessMode === 'existing' ? accessAppId : undefined} value={loginMethods} onChange={setLoginMethods} />}
                </div>
              )}

              {isPublic && (
                <ApplicationPublicHostnames rows={publicUrlConfigs} onChange={setPublicUrlConfigs}
                  zoneOptions={zoneOptions} disabled={loading} />
              )}
            </div>
          )}

          {/* Step 3: Policy */}
          {step === 2 && (
            <div className="space-y-5">
              {isProtected ? <p className="text-sm text-slate-300">Select a reusable Cloudflare Access policy for the protected hostnames.</p> : <div className="grid grid-cols-2 gap-3">
                {([
                  { value: 'OPEN', label: 'WARP route only', desc: 'Access follows your Cloudflare team and Gateway rules.' },
                  { value: 'RESTRICTED', label: 'WARP route with Access policy', desc: 'Apply a reusable Access policy to this origin and port.' },
                ] as const).map(opt => (
                  <label key={opt.value} className="cursor-pointer">
                    <input type="radio" className="sr-only" checked={policyType === opt.value} onChange={() => {
                      setPolicyType(opt.value);
                      setLoginMethods(undefined);
                    }} />
                    <div className={`rounded-xl p-4 border h-full transition-all ${policyType === opt.value ? 'border-[#f38020]/50 bg-[#f38020]/10' : 'border-white/10 bg-white/[0.02] hover:bg-white/5'}`}>
                      <span className="block text-sm font-semibold text-white mb-1">{opt.label}</span>
                      <span className="block text-xs text-slate-400">{opt.desc}</span>
                    </div>
                  </label>
                ))}
              </div>}

              {(isProtected || policyType === 'RESTRICTED') && (
                <div className="space-y-4 pt-4 border-t border-white/5 animate-in slide-in-from-top-2 duration-300">
                  <div>
                    <p className="block text-xs font-semibold text-slate-300 mb-2">Reusable Access policies</p>
                    <div className="space-y-2">
                      {policiesLoading && <p role="status" className="text-sm text-slate-400">Loading Access policies…</p>}
                      {policyError && <div className="flex items-center gap-2"><p role="alert" className="text-sm text-red-400">{policyError}</p><button type="button" onClick={loadPolicyOptions} className="btn-ghost text-sm">Retry</button></div>}
                      {!policiesLoading && !policyError && policies.length === 0 && (
                        <p className="text-sm text-slate-500 py-4 text-center">No policies available. <Link href="/policies" className="text-[#f38020] hover:underline">Create one first.</Link></p>
                      )}
                      {policies.map((policy) => (
                        <label key={policy.id} className="cursor-pointer mb-2">
                          <input type="radio" name="application-access-policy" className="sr-only" checked={selectedPolicy === policy.id} onChange={() => setSelectedPolicy(policy.id)} />
                          <div className={`mb-2 flex items-center gap-3 p-4 rounded-xl border transition-all ${selectedPolicy === policy.id ? 'border-[#f38020]/50 bg-[#f38020]/10' : 'border-white/10 bg-white/[0.02] hover:bg-white/5'}`}>
                            <div>
                              <span className="text-sm font-medium text-white">{policy.name}</span>
                            </div>
                            <span className="ml-auto text-xs font-mono text-slate-500">{policy.decision}</span>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              {requiresPolicy && <ApplicationLoginMethodFields value={loginMethods} onChange={setLoginMethods} />}
            </div>
          )}

          {/* Step 4: Tunnel */}
          {step === 3 && (
            <div className="space-y-6">
              {isWarp && <div className="space-y-2 rounded-xl border border-white/10 bg-white/5 p-4 text-sm">
                <h4 className="font-semibold text-white">Private deployment review</h4>
                <dl className="space-y-2">
                  <div><dt className="text-xs text-slate-400">Origin</dt><dd className="break-all font-mono text-white">{destinationUrl}</dd></div>
                  <div><dt className="text-xs text-slate-400">Tunnel</dt><dd className="text-white">{tunnels.find(tunnel => tunnel.id === selectedTunnel || tunnel.cfTunnelId === selectedTunnel)?.name || 'Select a tunnel below'}</dd></div>
                  <div><dt className="text-xs text-slate-400">Access</dt><dd className="text-white">{policyType === 'RESTRICTED' && reusablePolicy
                    ? `${reusablePolicy.name} (${reusablePolicy.decision})` : 'WARP route only'}</dd></div>
                </dl>
                <p className="text-xs text-slate-400">Configure Cloudflare One Client Split Tunnels to send this traffic through WARP. Private hostname routes also require Gateway DNS and proxy settings.</p>
              </div>}
              {isProtected && <div className="space-y-3 rounded-xl border border-white/10 bg-white/5 p-4 text-sm">
                <h4 className="font-semibold text-white">Protection review</h4>
                <div>
                  <p className="text-xs text-slate-400">Cloudflare Access policy</p>
                  <p className="text-white">{reusablePolicy?.name} <span className="text-slate-400">({reusablePolicy?.decision})</span></p>
                </div>
                <div>
                  <p className="text-xs text-slate-400">Public hostnames</p>
                  <ul className="mt-1 space-y-1 break-all font-mono text-xs text-white">
                    {publicUrls.map(hostname => <li key={hostname}>{hostname}</li>)}
                  </ul>
                </div>
              </div>}
              <div className="border border-[#f38020]/30 bg-[#f38020]/10 rounded-xl p-5 flex items-start gap-4">
                <span className="text-2xl" role="img" aria-label="link">🔗</span>
                <div>
                  <h4 className="text-sm font-bold text-white mb-1">Select Tunnel</h4>
                  <p className="text-xs text-slate-300">Choose which Cloudflare Tunnel should route traffic for this application.</p>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-2">Active Tunnels</label>
                <div className="space-y-2">
                  {tunnels.length === 0 && (
                    <p className="text-sm text-slate-500 py-4 text-center">No tunnels available. <Link href="/tunnels" className="text-[#f38020] hover:underline">Create one first.</Link></p>
                  )}
                  {tunnels.map((t) => (
                    <label key={t.id} className="cursor-pointer mb-1">
                      <input type="radio" className="sr-only" checked={selectedTunnel === t.id} onChange={() => setSelectedTunnel(t.id)} />
                      <div className={`flex items-center gap-3 p-4 rounded-xl border transition-all ${selectedTunnel === t.id ? 'border-[#f38020]/50 bg-[#f38020]/10' : 'border-white/10 bg-white/[0.02] hover:bg-white/5'}`}>
                        <div className={`w-2 h-2 rounded-full ${t.status === 'CONNECTED' ? 'bg-emerald-400' : 'bg-yellow-400'}`} />
                        <div>
                          <span className="text-sm font-medium text-white">{t.name}</span>
                          <span className="text-xs text-slate-400 ml-2">({t.status})</span>
                        </div>
                        <span className="ml-auto text-xs font-mono text-slate-500">{t.cfTunnelId?.slice(0, 12)}...</span>
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-5 border-t border-white/10 bg-black/20 flex justify-between items-center">
          <button onClick={prevStep} disabled={step === 0}
            className={`btn-ghost flex items-center gap-2 ${step === 0 ? 'invisible' : ''}`}>
            <ChevronLeft className="w-4 h-4" /> Back
          </button>
          {step === 3 || (step === 1 && isLocal) ? (
            <button onClick={handleSubmit} disabled={loading || !loginMethodSelectionValid(loginMethods) || (requiresPolicy && !policyReady) || (isLocal && ((accessMode === 'existing' && (accessLoading || !accessAppId)) || (accessMode === 'new' && (policiesLoading || !!policyError))))} className="btn-orange bg-emerald-500 hover:bg-emerald-400 shadow-[0_4px_14px_rgba(16,185,129,0.35)] disabled:opacity-50">
              {loading ? <span className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" /> : isLocal ? <>Save Application <Save className="w-4 h-4" /></> : <>Deploy App <Rocket className="w-4 h-4" /></>}
            </button>

          ) : (
            <button onClick={nextStep} disabled={step === 2 && requiresPolicy && (!policyReady || !loginMethodSelectionValid(loginMethods))} className="btn-orange disabled:opacity-50">
              Continue <ChevronRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Error Modal */}
      <Modal
        isOpen={errorModalOpen}
        onClose={() => setErrorModalOpen(false)}
        title="Error"
        maxWidth="sm"
        footer={<button onClick={() => setErrorModalOpen(false)} className="btn-orange w-full">Understand</button>}
      >
        <div className="flex flex-col items-center text-center space-y-4">
          <div className="w-16 h-16 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center">
            <AlertTriangle className="w-8 h-8 text-red-500" />
          </div>
          <p className="text-slate-300">{errorMessage}</p>
        </div>
      </Modal>
    </div>
  );
}
