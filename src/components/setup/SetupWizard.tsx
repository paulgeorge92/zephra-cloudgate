'use client';
import { requireActionSuccess, toast } from '@/lib/toast';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ChevronRight, ChevronLeft, ShieldCheck, Hash, Cloud, Server,
  CheckCircle, ArrowRight, Check, ExternalLink, AlertCircle, X,
  XCircle
} from 'lucide-react';
import {
  setupAdmin, saveCloudflareConfig, saveSmtpConfig, saveServerProfile,
  completeSetup, getMe, getServerProfile, login
} from '@/lib/api';
import ServerLogoFields from '@/components/branding/ServerLogoFields';
import TelegramSettings from '@/components/settings/TelegramSettings';
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectPortal,
} from '../ui/select';
import { CloudflareConfigData, SmtpConfigData, ServerProfile, SetupAdminData, SetupVerificationResult, User } from '@shared/types';

const STEPS = [
  { id: 1, label: 'Admin Profile' },
  { id: 2, label: 'Cloudflare Account' },
  { id: 3, label: 'API Credentials' },
  { id: 4, label: 'Zero Trust' },
  { id: 5, label: 'Server Profile' },
  { id: 6, label: 'Notifications' },
  { id: 7, label: 'Verification' },
  { id: 8, label: 'Complete' },
];

const CLOUDFLARE_CHECKS = [
  { key: 'credentials', label: 'Cloudflare Email and Global API Key' },
  { key: 'account', label: 'Cloudflare Account ID and account details' },
] as const;
const emptyServerProfile: ServerProfile = { name: '', website: '', description: '' };

// ─── Inline error banner ──────────────────────────────────────────────────────
function ErrorBanner({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div className="flex items-start gap-3 bg-red-500/10 border border-red-500/40 rounded-xl px-4 py-3 mb-6 animate-in fade-in slide-in-from-top-2 duration-200">
      <AlertCircle className="w-4 h-4 text-red-400 mt-0.5 shrink-0" />
      <p className="text-sm text-red-300 leading-snug flex-1">{message}</p>
      <button onClick={onDismiss} className="text-red-400/60 hover:text-red-300 transition-colors shrink-0">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

// ─── Field-level error message ────────────────────────────────────────────────
function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p className="text-xs text-red-400 mt-1.5 ml-0.5 flex items-center gap-1">
      <AlertCircle className="w-3 h-3 shrink-0" /> {message}
    </p>
  );
}

// ─── Validated input className ────────────────────────────────────────────────
function inputCls(hasError: boolean) {
  return `input-glass ${hasError ? 'border-red-500/60 focus:border-red-500 focus:shadow-[0_0_0_1px_rgb(239,68,68,0.6),0_0_15px_rgba(239,68,68,0.15)]' : ''}`;
}

export default function SetupWizard({ adminExists }: { adminExists: boolean }) {
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [verifyResult, setVerifyResult] = useState<SetupVerificationResult | null>(null);
  const [bannerError, setBannerError] = useState('');
  const [adminProfile, setAdminProfile] = useState<Pick<User, 'name' | 'email'> | null>(null);
  const [checkingSession, setCheckingSession] = useState(adminExists);
  const router = useRouter();

  // Form state
  const [admin, setAdmin] = useState<Required<SetupAdminData> & { confirm: string }>({ name: '', email: '', password: '', confirm: '' });
  const [adminErrors, setAdminErrors] = useState<Record<string, string>>({});

  const [cf, setCf] = useState<CloudflareConfigData & { teamName: string }>({ accountId: '', email: '', globalApiKey: '', teamName: '' });
  const [server, setServer] = useState<ServerProfile>(emptyServerProfile);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [smtp, setSmtp] = useState<SmtpConfigData & { encryption: string }>({ host: '', port: 587, username: '', password: '', encryption: 'TLS' });

  const progress = ((step - 1) / (STEPS.length - 1)) * 100;

  useEffect(() => {
    if (!adminExists) return;
    let active = true;
    getServerProfile().then(({ data }) => {
      if (active && data.result) {
        setServer(current => current === emptyServerProfile ? { ...current, ...data.result } : current);
      }
    }).catch(() => { /* A partial profile save preserves an existing logo. */ });
    return () => { active = false; };
  }, [adminExists]);

  useEffect(() => {
    if (!adminExists) return;

    const token = localStorage.getItem('auth_token');
    if (!token) {
      setCheckingSession(false);
      return;
    }

    let active = true;
    getMe(true).then(({ data, status }) => {
      if (!active) return;
      if (data.success && data.result?.role === 'ADMIN') {
        setAdminProfile(data.result);
      } else if (status === 401 && localStorage.getItem('auth_token') === token) {
        localStorage.removeItem('auth_token');
      }
    }).catch(() => {
      if (active) setBannerError('Could not verify the saved session. Sign in to continue setup.');
    }).finally(() => {
      if (active) setCheckingSession(false);
    });

    return () => { active = false; };
  }, [adminExists]);

  // ── Validation ──────────────────────────────────────────────────────────────
  function validateAdmin(): boolean {
    const errors: Record<string, string> = {};

    if (!admin.name.trim())
      errors.name = 'Full name is required.';

    if (!admin.email.trim())
      errors.email = 'Email address is required.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(admin.email))
      errors.email = 'Please enter a valid email address.';

    if (!admin.password)
      errors.password = 'Password is required.';
    else if (admin.password.length < 8)
      errors.password = 'Password must be at least 8 characters.';

    if (!admin.confirm)
      errors.confirm = 'Please confirm your password.';
    else if (admin.password && admin.confirm !== admin.password)
      errors.confirm = 'Passwords do not match.';

    setAdminErrors(errors);
    return Object.keys(errors).length === 0;
  }

  // Clear a single field error when user starts typing
  function clearAdminError(key: string) {
    if (adminErrors[key]) {
      setAdminErrors(e => { const n = { ...e }; delete n[key]; return n; });
    }
  }

  // ── handleNext ──────────────────────────────────────────────────────────────
  async function handleNext() {
    setBannerError('');
    // Client-side validation
    if (step === 1 && !adminProfile) {
      if (adminExists) {
        if (!admin.email.trim() || !admin.password) {
          toast.error('Enter the admin email and password to continue setup.');
          return;
        }
      } else if (!validateAdmin()) {
        return;
      }
    }
    if (step === 2 && !/^[a-f0-9]{32}$/i.test(cf.accountId.trim())) {
      toast.error('Enter a 32-character hexadecimal Cloudflare Account ID.');
      return;
    }
    if (step === 3) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cf.email.trim()) || !cf.globalApiKey?.trim()) {
        toast.error('Enter a valid Cloudflare email and Global API Key.');
        return;
      }
    }

    if (step === 2 || step === 3) {
      setStep(s => s + 1);
      return;
    }
    if (step === 4 && !cf.teamName.trim()) {
      toast.error('Enter your Cloudflare Zero Trust team name.');
      return;
    }

    setLoading(true);
    try {
      if (step === 1) {
        if (!adminProfile) {
          const { email, name, password } = admin;
          const res = adminExists ? await login(email.trim(), password) : await setupAdmin({ email, name, password });
          const session = res.data.result;
          if (!res.data.success || !session?.access_token || session.user.role !== 'ADMIN') {
            toast.error('Sign in with the local admin account to continue setup.');
            return;
          }
          localStorage.setItem('auth_token', session.access_token);
          setAdminProfile(session.user);
          setAdmin({ name: '', email: '', password: '', confirm: '' });
        }
      } else if (step === 4) {
        const { data } = await saveCloudflareConfig({
          accountId: cf.accountId,
          email: cf.email,
          globalApiKey: cf.globalApiKey,
          teamName: cf.teamName.trim(),
        });
        requireActionSuccess(data, 'Could not save Cloudflare settings.');
      } else if (step === 5) {
        const { data } = await saveServerProfile(server, logoFile);
        if (!data.success || !data.result) {
          toast.error(data.message || 'Could not save the server profile.');
          return;
        }
        const { name, logoUrl, website, description } = data.result;
        setServer({ name, logoUrl, website, description });
        setLogoFile(null);
      } else if (step === 6) {
        // Only save if some info is provided, otherwise treat as skip
        if (smtp.host.trim()) {
          const { data } = await saveSmtpConfig(smtp);
          requireActionSuccess(data, 'Could not save SMTP settings.');
        }
        setVerifyResult(null);
      } else if (step === 7) {
        setVerifyResult(null);
        const { data } = await completeSetup();
        setVerifyResult(data.result ?? null);
        if (!data.success || !data.result?.credentials.success || !data.result.account.success) {
          toast.error(data.message || 'Cloudflare verification failed. Check your credentials and try again.');
          return;
        }
      }

      if (step === 8) {
        toast.success('Setup completed.');
        router.replace('/dashboard');
        return;
      }
      setStep(s => s + 1);

    } catch (e: any) {
      const msg =
        e?.response?.data?.message ||
        (Array.isArray(e?.response?.data?.errors)
          ? e.response.data.errors.join(' ')
          : null) ||
        'Something went wrong. Please try again.';
      toast.error(Array.isArray(msg) ? msg.join(' ') : msg);
    } finally {
      setLoading(false);
    }
  }

  // ── Admin fields config ─────────────────────────────────────────────────────
  const adminFields = [
    { label: 'Full Name', type: 'text', key: 'name', placeholder: 'John Doe', required: true },
    { label: 'Email', type: 'email', key: 'email', placeholder: 'admin@example.com', required: true },
    { label: 'Password', type: 'password', key: 'password', placeholder: '••••••••', required: true },
    { label: 'Confirm Password', type: 'password', key: 'confirm', placeholder: '••••••••', required: true },
  ] as const;

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-3 py-5 sm:px-4 sm:py-12">
      {/* Header */}
      <div className="text-center mb-8 w-full max-w-4xl">
        <div className="flex items-center justify-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-[#f38020] flex items-center justify-center shadow-[0_0_20px_rgba(243,128,32,0.4)]">
            <Cloud className="w-5 h-5 text-white" />
          </div>
          <span className="text-xl font-bold text-white">Zephra CloudGate</span>
        </div>
        <h1 className="text-2xl font-bold">
          <span className="text-[#f38020]">{step}/{STEPS.length}:</span>{' '}
          <span className="text-white">{STEPS[step - 1].label}</span>
        </h1>
        {/* Progress bar */}
        <div className="w-full max-w-3xl mx-auto h-1 bg-white/10 rounded-full mt-6 mb-4 overflow-hidden">
          <div className="h-full bg-[#f38020] rounded-full transition-all duration-500" style={{ width: `${progress}%` }} />
        </div>
        {/* Step nav */}
        <div className="mx-auto hidden max-w-3xl flex-wrap justify-center gap-x-4 gap-y-2 px-2 text-xs font-medium sm:flex lg:justify-between">
          {STEPS.map((s) => (
            <span key={s.id} className={step === s.id ? 'text-white' : step > s.id ? 'text-[#f38020]' : 'text-slate-500'}>
              {step > s.id ? <Check className="w-3 h-3 inline mr-1" /> : null}{s.label}
            </span>
          ))}
        </div>
      </div>

      {/* Card */}
      <div className="glass-panel w-full max-w-4xl p-4 sm:p-8 lg:p-10">
        {/* Global error banner */}
        {bannerError && <ErrorBanner message={bannerError} onDismiss={() => setBannerError('')} />}

        {/* ── STEP 1: Admin Profile ───────────────────────────────────────── */}
        {step === 1 && (
          <div className="flex gap-10 items-stretch">
            <div className="min-w-0 flex-1 break-words">
              <h2 className="text-2xl font-bold text-white mb-2">{adminExists || adminProfile ? 'Resume Setup' : 'Setup Admin Profile'}</h2>
              {checkingSession ? <p role="status" className="text-slate-400 text-sm">Checking your admin session…</p> : adminProfile ? (
                <div className="space-y-2">
                  <p className="text-slate-400 text-sm">Your admin profile is ready. Continue to Cloudflare setup.</p>
                  <p className="text-white font-medium">{adminProfile.name || adminProfile.email}</p>
                  {adminProfile.name && <p className="text-slate-400 text-sm">{adminProfile.email}</p>}
                </div>
              ) : (
              <>
              <p className="text-slate-400 text-sm mb-8">{adminExists
                ? 'An admin account already exists. Sign in to finish setting up CloudGate.'
                : 'Create the root account for your home server manager.'}</p>
              <div className="max-w-md space-y-5">
                {adminFields.filter(f => !adminExists || f.key === 'email' || f.key === 'password').map(f => (
                  <div key={f.key}>
                    <label htmlFor={`setup-admin-${f.key}`} className="flex items-center gap-1 text-xs font-semibold text-white mb-1.5 ml-0.5">
                      {f.label}
                      <span className="text-red-400 ml-0.5">*</span>
                    </label>
                    <input
                      id={`setup-admin-${f.key}`}
                      autoComplete={f.key === 'password' && adminExists ? 'current-password' : f.key === 'password' || f.key === 'confirm' ? 'new-password' : f.key}
                      type={f.type}
                      placeholder={f.placeholder}
                      value={admin[f.key]}
                      onChange={(e) => {
                        setAdmin(a => ({ ...a, [f.key]: e.target.value }));
                        clearAdminError(f.key);
                      }}
                      className={inputCls(!!adminErrors[f.key])}
                    />
                    <FieldError message={adminErrors[f.key]} />
                  </div>
                ))}
                <p className="text-xs text-slate-500 mt-2">
                  <span className="text-red-400">*</span> All fields are required
                </p>
              </div>
              </>
              )}
            </div>
            <div className="hidden w-1/2 shrink-0 items-center justify-center pt-4 md:flex">
              <div className="relative w-64 h-64">
                <div className="absolute inset-0 bg-[#f38020]/10 rounded-full blur-3xl" />
                <div className="absolute inset-4 rounded-3xl bg-[#111216] border border-white/10 shadow-2xl flex items-center justify-center -rotate-3 hover:rotate-0 transition-transform duration-500">
                  <div className="flex flex-col items-center gap-2">
                    <div className="w-20 h-20 rounded-full bg-[#181a1f] border border-white/10 flex items-center justify-center shadow-inner mb-4 transition-transform duration-500 ease-out">
                      <ShieldCheck className="w-10 h-10 text-[#f38020]" />
                    </div>
                    <div className="h-2 w-24 bg-white/10 rounded-full" />
                    <div className="h-2 w-16 bg-white/5 rounded-full" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── STEP 2: Cloudflare Account ──────────────────────────────────── */}
        {step === 2 && (
          <div className="flex gap-10 items-center">
            <div className="min-w-0 flex-1">
              <h2 className="text-2xl font-bold text-white mb-4 italic">Setup Cloudflare Account</h2>
              <ol className="space-y-4 text-slate-400 text-sm list-decimal pl-5 mb-8">
                <li className="pl-2">Go to <a href="https://dash.cloudflare.com/sign-up" target="_blank" className="text-white underline">cloudflare.com <ExternalLink className="w-3 h-3 inline" /></a></li>
                <li className="pl-2"><strong className="text-white">Sign up</strong> and create your Cloudflare account.</li>
                <li className="pl-2">Once logged in, navigate to the <strong className="text-white">Account Home</strong>.</li>
                <li className="pl-2">Click the top-right menu → <strong className="text-white">Copy Account ID</strong>.</li>
              </ol>
              <div>
                <label className="block text-xs font-semibold text-white mb-1.5 ml-0.5">Enter your Account ID</label>
                <div className="relative">
                  <Hash className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                  <input type="text" placeholder="e.g. 1a2b3c4d5e..." value={cf.accountId}
                    onChange={(e) => setCf(c => ({ ...c, accountId: e.target.value }))}
                    className="input-glass pl-10 font-mono text-[#f38020]" />
                </div>
              </div>
            </div>
            <div className="hidden w-1/2 shrink-0 overflow-hidden rounded-xl border border-gray-100 bg-white p-4 shadow-2xl md:block">
              <div className="flex justify-between items-center mb-6">
                <div className="text-gray-700 font-semibold text-sm">Account home</div>
                <div className="relative">
                  <div className="bg-blue-600 text-white text-xs font-bold px-3 py-1.5 rounded flex items-center gap-1 cursor-pointer"><span>⋯</span></div>
                  <div className="absolute right-0 top-10 w-56 bg-white border border-gray-200 rounded shadow-lg z-10">
                    <div className="border-2 border-orange-500 p-2 text-xs text-gray-800 flex justify-between items-center bg-orange-50">Copy account ID <span>⎘</span></div>
                    <div className="p-2 text-xs text-gray-500">Change account name</div>
                    <div className="p-2 text-xs text-gray-500">Manage members</div>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 opacity-40">
                <div className="border rounded p-3 h-24" />
                <div className="border rounded p-3 h-24" />
              </div>
            </div>
          </div>
        )}

        {/* ── STEP 3: API Credentials ─────────────────────────────────────── */}
        {step === 3 && (
          <div className="flex gap-10">
            <div className="min-w-0 flex-1 space-y-6">
              <h2 className="text-2xl font-bold text-white mb-2 italic">Create API Credentials</h2>
              {[
                { label: 'Cloudflare Email', type: 'email', key: 'email', placeholder: 'email@example.com', hint: '' },
                { label: 'Global API Key', type: 'password', key: 'globalApiKey', placeholder: '••••••••', hint: 'User Icon → My Profile → API Tokens → Global API Key' },
              ].map(f => (
                <div key={f.key}>
                  <label className="block text-xs font-semibold text-white mb-1.5 ml-0.5">{f.label}</label>
                  {f.hint && <p className="text-xs text-slate-500 mb-1.5 ml-0.5">{f.hint}</p>}
                  <input type={f.type} placeholder={f.placeholder} value={cf[f.key as keyof CloudflareConfigData] || ''}
                    onChange={(e) => setCf(c => ({ ...c, [f.key]: e.target.value }))}
                    className="input-glass font-mono text-sm" />
                </div>
              ))}
            </div>
            {/* <div className="w-80 shrink-0 bg-white/[0.02] border border-[#f38020]/20 rounded-xl p-6">
              <h4 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
                <Key className="w-4 h-4 text-[#f38020]" /> Required Token Permissions
              </h4>
              <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1 custom-scrollbar">
                {[
                  ['Account - SCIM Provisioning', 'Edit'],
                  ['Account - Access: Apps', 'Edit'],
                  ['Account - Cloudflare Tunnel', 'Edit'],
                  ['Account - Access Audit Logs', 'Read'],
                  ['Account - Access: Apps/Policies', 'Edit'],
                  ['Account - Account Analytics', 'Read'],
                  ['Zone - Zone', 'Read'],
                  ['Zone - DNS', 'Edit'],
                  ['Zone - Analytics', 'Read'],
                ].map(([perm, action]) => (
                  <div key={perm} className="text-xs bg-white/5 border border-white/10 px-3 py-2 rounded flex justify-between">
                    <span className="font-medium text-[#f38020]">{perm}</span>
                    <span className="text-slate-300">{action}</span>
                  </div>
                ))}
              </div>
            </div> */}
          </div>
        )}

        {/* ── STEP 4: Zero Trust ──────────────────────────────────────────── */}
        {step === 4 && (
          <div className="max-w-2xl mx-auto text-center py-4">
            <div className="w-20 h-20 bg-white/5 border border-white/10 flex items-center justify-center rounded-2xl mx-auto mb-8 shadow-inner">
              <ShieldCheck className="w-10 h-10 text-[#f38020]" />
            </div>
            <h2 className="text-2xl font-bold text-white mb-4 italic">Activate Zero Trust</h2>
            <p className="text-slate-400 leading-relaxed mb-8">
              In your Cloudflare Dashboard, navigate to <strong className="text-white">Zero Trust</strong>. Subscribe to the <strong className="text-white">Free Plan</strong> (supports up to 50 users). You may need a payment method, but won&apos;t be charged.
            </p>
            <div>
              <label className="block text-sm font-semibold text-white mb-3">Your Zero Trust team name</label>
              <div className="input-glass mx-auto flex max-w-sm items-center gap-1.5">
                <input type="text" placeholder="my-awesome-team" value={cf.teamName}
                  onChange={(e) => setCf(c => ({ ...c, teamName: e.target.value }))}
                  className="min-w-0 flex-1 bg-transparent outline-none" />
                <span className="shrink-0 text-xs text-slate-500 select-none">.cloudflareaccess.com</span>
              </div>
            </div>
          </div>
        )}

        {/* ── STEP 5: Server Profile ──────────────────────────────────────── */}
        {step === 5 && (
          <div className="flex gap-10 items-center">
            <div className="flex-1">
              <h2 className="text-2xl font-bold text-white mb-2 italic">Home Server Profile</h2>
              <p className="text-slate-400 text-sm mb-8">Give your home server a unique identity.</p>
              <div className="space-y-5 max-w-md">
                {[
                  { label: 'Server Name', key: 'name', placeholder: 'e.g. Zephra Nexus' },
                  { label: 'Website (optional)', key: 'website', placeholder: 'https://' },
                  { label: 'Description (optional)', key: 'description', placeholder: 'My home server' },
                ].map(f => (
                  <div key={f.key}>
                    <label className="block text-xs font-semibold text-white mb-1.5 ml-0.5">{f.label}</label>
                    <input type="text" placeholder={f.placeholder} value={server[f.key as keyof ServerProfile] || ''}
                      onChange={(e) => setServer(s => ({ ...s, [f.key]: e.target.value }))}
                      className="input-glass" />
                  </div>
                ))}
                <ServerLogoFields url={server.logoUrl} file={logoFile} disabled={loading} onChange={(logoUrl, file) => {
                  setServer(s => ({ ...s, logoUrl }));
                  setLogoFile(file);
                }} />
              </div>
            </div>
            <div className="hidden w-1/2 shrink-0 items-center justify-center md:flex">
              <div className="relative w-72 h-72">
                <div className="absolute inset-0 bg-blue-600/10 rounded-full blur-3xl" />
                <div className="absolute inset-x-4 top-10 bottom-6 rounded-2xl bg-[#0a0a0a] border border-white/10 shadow-2xl flex flex-col overflow-hidden rotate-2 hover:rotate-0 transition-transform duration-500">
                  <div className="h-32 bg-gradient-to-br from-[#1e2025] to-[#111216] border-b border-white/5 flex items-center justify-center relative">
                    <div className="w-16 h-16 rounded-2xl bg-[#1e2025] border border-white/10 flex items-center justify-center">
                      <Server className="w-8 h-8 text-blue-400" />
                    </div>
                  </div>
                  <div className="flex-1 px-6 pt-4 pb-4 flex flex-col items-center">
                    <div className="h-3 w-32 bg-white/10 rounded-full mb-2" />
                    <div className="h-2 w-48 bg-white/5 rounded-full mb-4" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── STEP 6: SMTP ────────────────────────────────────────────────── */}
        {step === 6 && (
          <div>
            <h2 className="text-2xl font-bold text-white mb-2 italic">SMTP Configuration</h2>
            <p className="text-slate-400 text-sm mb-8">Configure email for alerts and notifications.</p>
            <div className="grid max-w-2xl gap-4 sm:grid-cols-2 sm:gap-5">
              <div>
                <label className="block text-xs font-semibold text-white mb-1.5">SMTP Host</label>
                <input type="text" placeholder="smtp.gmail.com" value={smtp.host}
                  onChange={(e) => setSmtp(s => ({ ...s, host: e.target.value }))} className="input-glass" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-white mb-1.5">Port</label>
                <input type="number" placeholder="587" value={smtp.port}
                  onChange={(e) => setSmtp(s => ({ ...s, port: +e.target.value }))} className="input-glass" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-white mb-1.5">Username</label>
                <input type="text" placeholder="you@example.com" value={smtp.username}
                  onChange={(e) => setSmtp(s => ({ ...s, username: e.target.value }))} className="input-glass" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-white mb-1.5">Password</label>
                <input type="password" placeholder="••••••••" value={smtp.password}
                  onChange={(e) => setSmtp(s => ({ ...s, password: e.target.value }))} className="input-glass" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-white mb-1.5">Encryption</label>
                <Select value={smtp.encryption} onValueChange={(val) => val && setSmtp(s => ({ ...s, encryption: val }))}>
                  <SelectTrigger className="w-full" />
                  <SelectPortal>
                    <SelectContent>
                      <SelectItem value="TLS">TLS (STARTTLS)</SelectItem>
                      <SelectItem value="SSL">SSL (implicit TLS)</SelectItem>
                      <SelectItem value="NONE">None</SelectItem>
                    </SelectContent>
                  </SelectPortal>
                </Select>
              </div>
              <label className="block text-xs font-semibold text-white">
                Sender email
                <input type="email" placeholder="Defaults to SMTP username" value={smtp.sender ?? ''}
                  onChange={e => setSmtp(s => ({ ...s, sender: e.target.value }))} className="input-glass mt-2" />
              </label>
            </div>
            <TelegramSettings onboarding />
          </div>
        )}

        {/* ── STEP 7: Verification ────────────────────────────────────────── */}
        {step === 7 && (
          <div className="max-w-xl mx-auto">
            <h2 className="text-2xl font-bold text-white mb-2 text-center italic">Verification</h2>
            <p className="text-slate-400 text-sm mb-8 text-center">We&apos;ll verify your Cloudflare credentials.</p>
            {!verifyResult ? (
              <div className="space-y-4">
                {CLOUDFLARE_CHECKS.map(({ key, label }) => (
                  <div key={key} className="flex items-center gap-4 bg-white/[0.02] border border-white/10 rounded-xl p-4">
                    <div className="w-8 h-8 rounded-full bg-[#f38020]/10 border border-[#f38020]/30 flex items-center justify-center">
                      <CheckCircle className="w-4 h-4 text-[#f38020]" />
                    </div>
                    <span className="text-sm text-slate-300">{label}</span>
                  </div>
                ))}
                <p className="text-xs text-slate-500 text-center mt-4 italic">Click &quot;Verify Now&quot; to run all checks.</p>
              </div>
            ) : (
              <div className="space-y-4">
                {CLOUDFLARE_CHECKS.map(({ key }) => (
                  <div key={key} className="flex items-center gap-4 bg-white/[0.02] border border-white/10 rounded-xl p-4">
                    <div className={`w-8 h-8 rounded-full border-2 flex items-center justify-center ${verifyResult[key].success ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-red-500/10 border-red-500/40'}`}>
                      {verifyResult[key].success ? <CheckCircle className="w-4 h-4 text-emerald-400" /> : <XCircle className="w-4 h-4 text-red-400" />}
                    </div>
                    <span className={`text-sm ${verifyResult[key].success ? 'text-emerald-400' : 'text-red-400'}`}>{verifyResult[key].message}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── STEP 8: Complete ────────────────────────────────────────────── */}
        {step === 8 && (
          <div className="max-w-lg mx-auto text-center py-4">
            <div className="w-24 h-24 rounded-full bg-emerald-500/10 border-2 border-emerald-500/40 flex items-center justify-center mx-auto mb-8 shadow-[0_0_40px_rgba(16,185,129,0.2)] animate-success-pop">
              <CheckCircle className="w-12 h-12 text-emerald-400" />
            </div>
            <h2 className="text-3xl font-bold text-white mb-4">Setup Complete! 🎉</h2>
            <p className="text-slate-400 leading-relaxed mb-8 italic">
              {verifyResult?.accountName ? `Connected to ${verifyResult.accountName}. ` : ''}Zephra CloudGate is ready.
            </p>
            <div className="flex items-center justify-center gap-3 text-sm text-slate-500">
              <CheckCircle className="w-4 h-4 text-emerald-400" /> Admin account created
              <CheckCircle className="w-4 h-4 text-emerald-400" /> Cloudflare connected
              <CheckCircle className="w-4 h-4 text-emerald-400" /> Server configured
            </div>
          </div>
        )}

        {/* Footer nav */}
        <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4 sm:mt-12 sm:pt-6">
          <div className="flex flex-wrap gap-2 sm:gap-4">
            {step > 1 && step < 8 && (
              <button onClick={() => setStep(s => s - 1)} disabled={loading} className="btn-ghost flex items-center gap-2">
                <ChevronLeft className="w-4 h-4" /> Back
              </button>
            )}
            {step === 6 && (
              <button onClick={() => { setStep(s => s + 1); setVerifyResult(null) }} className="btn-ghost text-slate-400 hover:text-white transition-colors flex items-center gap-2 border border-white/5 px-4 rounded-xl">
                Skip for now
              </button>
            )}
          </div>
          <button onClick={handleNext} disabled={loading || checkingSession} className="btn-orange ml-auto">
            {loading ? (
              <span className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" />
            ) : step === 1 && adminExists && !adminProfile ? (
              <>Sign In and Continue <ChevronRight className="w-4 h-4" /></>
            ) : step === 7 ? (
              <>Verify Now <ChevronRight className="w-4 h-4" /></>
            ) : step === 8 ? (
              <>Go to Dashboard <ArrowRight className="w-4 h-4" /></>
            ) : (
              <>Next <ChevronRight className="w-4 h-4" /></>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
