'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isAxiosError } from 'axios';
import { Save, Cloud, Server, Mail, ShieldCheck, Hash, AlertCircle, CheckCircle, Download } from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import ServerLogoFields from '@/components/branding/ServerLogoFields';
import AccessGrantEmails from '@/components/settings/AccessGrantEmails';
import { getCloudflareConfig, getSmtpConfig, getServerProfile, saveCloudflareConfig, saveSmtpConfig, saveServerProfile, getMe, updateAdminProfile, importCloudflareData, sendSmtpTest } from '@/lib/api';
import { Select, SelectTrigger, SelectContent, SelectItem, SelectPortal } from '@/components/ui/select';
import { CloudflareConfigData, SmtpConfigData, ServerProfile } from '@shared/types';

export default function SettingsPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [serverProfileLoaded, setServerProfileLoaded] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);

  const [cf, setCf] = useState<CloudflareConfigData & { teamName: string }>({
    accountId: '', email: '', globalApiKey: '', teamName: ''
  });
  const [server, setServer] = useState<ServerProfile>({
    name: '', logoUrl: '', website: '', description: ''
  });
  const [smtp, setSmtp] = useState<SmtpConfigData & { encryption: string }>({
    host: '', port: 587, username: '', password: '', encryption: 'TLS'
  });
  const [account, setAccount] = useState({
    email: '', currentPassword: '', password: '', confirm: ''
  });
  const [savedAdminEmail, setSavedAdminEmail] = useState<string | null>(null);
  const accountChanged = savedAdminEmail !== null &&
    (account.email.trim().toLowerCase() !== savedAdminEmail || !!account.password || !!account.confirm);
  const savingAccount = saving === 'account';

  useEffect(() => {
    const loadData = async () => {
      try {
        const [cfRes, smtpRes, serverRes, meRes] = await Promise.allSettled([
          getCloudflareConfig(),
          getSmtpConfig(),
          getServerProfile(),
          getMe()
        ]);
        if (cfRes.status === 'fulfilled') setCf(prev => ({ ...prev, ...cfRes.value.data.result }));
        if (smtpRes.status === 'fulfilled') setSmtp(prev => ({ ...prev, ...smtpRes.value.data.result }));
        if (serverRes.status === 'fulfilled' && serverRes.value.data.success) {
          setServer(prev => ({ ...prev, ...serverRes.value.data.result }));
          setServerProfileLoaded(true);
        }
        const profile = meRes.status === 'fulfilled' ? meRes.value.data.result : null;
        if (profile?.role === 'ADMIN') {
          setAccount(prev => ({ ...prev, email: profile.email }));
          setSavedAdminEmail(profile.email);
        }
      } catch (err) {
        console.error('Failed to load settings:', err);
      } finally {
        setLoading(false);
      }
    };
    loadData();
  }, []);

  const handleSaveCf = async () => {
    setSaving('cf');
    try {
      await saveCloudflareConfig({
        accountId: cf.accountId,
        email: cf.email,
        globalApiKey: cf.globalApiKey,
        teamName: cf.teamName,
      });
      setMessage({ type: 'success', text: 'Cloudflare configuration saved successfully.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.response?.data?.message || 'Failed to save Cloudflare config.' });
    } finally {
      setSaving(null);
    }
  };

  const handleImportCf = async () => {
    setSaving('import');
    try {
      const result = (await importCloudflareData())?.data.result?.result;
      const { users, applications } = result || { users: 0, applications: 0 }
      setMessage({
        type: 'success',
        text: `Import completed: ${users} users and  ${applications} applications synced.`
      });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.response?.data?.message || 'Failed to import Cloudflare data.' });
    } finally {
      setSaving(null);
    }
  };

  const handleSaveServer = async () => {
    if (!serverProfileLoaded || saving) return;
    setSaving('server');
    try {
      const { data } = await saveServerProfile(server, logoFile);
      if (!data.success || !data.result) throw new Error(data.message || 'Failed to update server profile.');
      const { name, logoUrl, website, description } = data.result;
      setServer({ name, logoUrl, website, description });
      setLogoFile(null);
      setMessage({ type: 'success', text: 'Server profile updated successfully.' });
      window.dispatchEvent(new CustomEvent('server-branding-updated'));
    } catch (error) {
      const detail = isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : undefined;
      setMessage({ type: 'error', text: detail || 'Failed to update server profile.' });
    } finally {
      setSaving(null);
    }
  };

  const handleSaveSmtp = async () => {
    setSaving('smtp');
    try {
      await saveSmtpConfig(smtp);
      setSmtp(prev => ({ ...prev, password: '' }));
      setMessage({ type: 'success', text: 'SMTP settings saved successfully.' });
    } catch (error) {
      const detail = isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : undefined;
      setMessage({ type: 'error', text: detail || 'Failed to save SMTP settings.' });
    } finally {
      setSaving(null);
    }
  };

  const handleSmtpTest = async () => {
    setSaving('smtp-test');
    try {
      const { data } = await sendSmtpTest(smtp);
      setMessage({ type: 'success', text: `SMTP accepted the test email for ${data.result?.recipient ?? 'your administrator address'}.` });
    } catch (error) {
      const detail = isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : undefined;
      setMessage({ type: 'error', text: detail || 'CloudGate could not send the SMTP test email.' });
    } finally {
      setSaving(null);
    }
  };

  const handleSaveAccount = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !accountChanged) return;
    if (account.password !== account.confirm) {
      setMessage({ type: 'error', text: 'Passwords do not match.' });
      return;
    }
    if (account.password && (account.password.length < 8 || new TextEncoder().encode(account.password).length > 72)) {
      setMessage({ type: 'error', text: 'Use a password with at least 8 characters and at most 72 UTF-8 bytes.' });
      return;
    }
    setMessage(null);
    setSaving('account');
    try {
      const email = account.email.trim().toLowerCase();
      const { data } = await updateAdminProfile({
        currentPassword: account.currentPassword,
        ...(email !== savedAdminEmail && { email }),
        ...(account.password && { password: account.password }),
      });
      if (!data.success || !data.result) throw new Error(data.message || 'Failed to update account.');
      setSavedAdminEmail(data.result.user.email);
      setAccount({ email: data.result.user.email, currentPassword: '', password: '', confirm: '' });
      if (data.result.signInRequired) {
        localStorage.removeItem('auth_token');
        router.replace('/login');
        return;
      }
      setMessage({ type: 'success', text: 'Admin account updated successfully.' });
    } catch (error) {
      const text = isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : undefined;
      setMessage({ type: 'error', text: text || 'Failed to update account.' });
    } finally {
      setSaving(null);
    }
  };

  if (loading) {
    return (
      <AppLayout>
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <div className="max-w-5xl mx-auto space-y-8">
        <div>
          <h1 className="text-3xl font-bold text-white mb-2">Settings</h1>
          <p className="text-slate-400 text-sm">Manage your server identity, Cloudflare integration, and system notifications.</p>
        </div>

        {message && (
          <div className={`p-4 rounded-xl border flex items-center gap-3 animate-in fade-in slide-in-from-top-2 ${message.type === 'success' ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400' : 'bg-red-500/10 border-red-500/30 text-red-400'
            }`}>
            {message.type === 'success' ? <CheckCircle className="w-5 h-5" /> : <AlertCircle className="w-5 h-5" />}
            <span className="text-sm font-medium">{message.text}</span>
            <button onClick={() => setMessage(null)} className="ml-auto text-xs opacity-50 hover:opacity-100">Dismiss</button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
          {/* Sidebar Tabs */}
          <div className="lg:col-span-1 space-y-2">
            {[
              { id: 'server', label: 'Server Profile', icon: Server },
              { id: 'account', label: 'Admin Account', icon: ShieldCheck },
              { id: 'cloudflare', label: 'Cloudflare', icon: Cloud },
              { id: 'smtp', label: 'SMTP Settings', icon: Mail },
            ].map(tab => (
              <button key={tab.id} onClick={() => document.getElementById(tab.id)?.scrollIntoView({ behavior: 'smooth' })}
                className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-medium text-slate-400 hover:text-white hover:bg-white/5 transition-all">
                <tab.icon className="w-4 h-4" />
                {tab.label}
              </button>
            ))}
          </div>

          <div className="lg:col-span-3 space-y-8">
            {/* Server Profile Section */}
            <section id="server" className="glass-panel p-8">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center">
                  <Server className="w-5 h-5 text-blue-400" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-white">Server Profile</h2>
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Public Identity</p>
                </div>
                <button onClick={handleSaveServer} disabled={!!saving || !serverProfileLoaded} className="ml-auto btn-orange !py-2 !px-4 text-sm flex items-center gap-2 disabled:opacity-50">
                  {saving === 'server' ? <span className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" /> : <Save className="w-4 h-4" />}
                  Save
                </button>
              </div>

              {!serverProfileLoaded && <p role="alert" className="mb-4 text-sm text-red-400">Could not load the server profile. Reload Settings to try again.</p>}
              <fieldset disabled={saving === 'server' || !serverProfileLoaded} className="space-y-5">
                <div>
                  <label htmlFor="instance-name" className="mb-2 block text-xs font-semibold text-white">Instance Name</label>
                  <input id="instance-name" type="text" value={server.name} onChange={e => setServer(s => ({ ...s, name: e.target.value }))}
                    placeholder="e.g. Zephra Nexus" className="input-glass" />
                </div>
                <ServerLogoFields url={server.logoUrl} file={logoFile} onChange={(logoUrl, file) => {
                  setServer(s => ({ ...s, logoUrl }));
                  setLogoFile(file);
                }} />
                <div>
                  <label htmlFor="instance-description" className="mb-2 block text-xs font-semibold text-white">Description</label>
                  <textarea id="instance-description" value={server.description || ''} onChange={e => setServer(s => ({ ...s, description: e.target.value }))}
                    placeholder="My home server" className="input-glass min-h-[80px]" />
                </div>
              </fieldset>
            </section>

            {/* Admin Account Section */}
            <form id="account" onSubmit={handleSaveAccount} className="glass-panel p-8">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center">
                  <ShieldCheck className="w-5 h-5 text-emerald-400" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-white">Admin Account</h2>
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Security & Access</p>
                </div>
                <button type="submit" disabled={!!saving || !accountChanged} className="ml-auto btn-orange !py-2 !px-4 text-sm flex items-center gap-2 disabled:opacity-50">
                  {saving === 'account' ? <span className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" /> : <Save className="w-4 h-4" />}
                  Save Changes
                </button>
              </div>

              {savedAdminEmail === null && <p role="alert" className="text-sm text-red-400 mb-4">Could not load the admin account. Reload Settings to try again.</p>}
              <fieldset disabled={savedAdminEmail === null || savingAccount} className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="admin-email" className="block text-xs font-semibold text-white mb-2 ml-0.5">Admin Email</label>
                    <input id="admin-email" type="email" required autoComplete="username" value={account.email} onChange={e => setAccount({ ...account, email: e.target.value })}
                      className="input-glass font-mono text-sm" />
                  </div>
                  <div>
                    <label htmlFor="admin-current-password" className="block text-xs font-semibold text-white mb-2 ml-0.5 text-[#f38020]">Current Password</label>
                    <input id="admin-current-password" type="password" required autoComplete="current-password" value={account.currentPassword} onChange={e => setAccount({ ...account, currentPassword: e.target.value })}
                      placeholder="Required for account changes" className="input-glass font-mono text-sm border-[#f38020]/20" />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-white/5">
                  <div>
                    <label htmlFor="admin-new-password" className="block text-xs font-semibold text-white mb-2 ml-0.5">New Password</label>
                    <input id="admin-new-password" type="password" autoComplete="new-password" value={account.password} onChange={e => setAccount({ ...account, password: e.target.value })}
                      placeholder="Leave blank to keep current" className="input-glass font-mono text-sm" />
                  </div>
                  <div>
                    <label htmlFor="admin-confirm-password" className="block text-xs font-semibold text-white mb-2 ml-0.5">Confirm Password</label>
                    <input id="admin-confirm-password" type="password" autoComplete="new-password" value={account.confirm} onChange={e => setAccount({ ...account, confirm: e.target.value })}
                      placeholder="Confirm new password" className="input-glass font-mono text-sm" />
                  </div>
                </div>
                {account.password && <p className="text-sm text-slate-400">Changing your password signs you out on all devices.</p>}
              </fieldset>
            </form>

            {/* Cloudflare Section */}
            <section id="cloudflare" className="glass-panel p-8">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-10 h-10 rounded-xl bg-[#f38020]/10 border border-[#f38020]/20 flex items-center justify-center">
                  <Cloud className="w-5 h-5 text-[#f38020]" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-white">Cloudflare Integration</h2>
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Zero Trust Infrastructure</p>
                </div>
                <div className="ml-auto flex items-center gap-2">
                  <button onClick={handleImportCf} disabled={!!saving} className="btn-secondary !py-2 !px-4 text-sm flex items-center gap-2">
                    {saving === 'import' ? <span className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" /> : <Download className="w-4 h-4" />}
                    Import All
                  </button>
                  <button onClick={handleSaveCf} disabled={!!saving} className="btn-orange !py-2 !px-4 text-sm flex items-center gap-2">
                    {saving === 'cf' ? <span className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" /> : <Save className="w-4 h-4" />}
                    Save
                  </button>
                </div>
              </div>

              <div className="space-y-5">
                <div>
                  <label className="block text-xs font-semibold text-white mb-2 ml-0.5">Account ID</label>
                  <div className="relative">
                    <Hash className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                    <input type="text" value={cf.accountId} onChange={e => setCf({ ...cf, accountId: e.target.value })}
                      className="input-glass pl-10 font-mono text-sm text-[#f38020]" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-white mb-2 ml-0.5">Cloudflare Email</label>
                  <input type="email" value={cf.email} onChange={e => setCf({ ...cf, email: e.target.value })}
                    className="input-glass font-mono text-sm" />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-white mb-2 ml-0.5">Zero Trust Team</label>
                    <div className="input-glass flex items-center pr-3">
                      <input type="text" value={cf.teamName} onChange={e => setCf({ ...cf, teamName: e.target.value })}
                        className="bg-transparent outline-none w-full" />
                      <span className="text-[10px] text-slate-500 shrink-0">.cloudflareaccess.com</span>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-white mb-2 ml-0.5">Global API Key</label>
                    <input type="password" value={cf.globalApiKey} onChange={e => setCf({ ...cf, globalApiKey: e.target.value })}
                      placeholder="••••••••" className="input-glass font-mono text-sm" />
                  </div>
                </div>
              </div>
            </section>

            {/* SMTP Section */}
            <section id="smtp" className="glass-panel p-8">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-10 h-10 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center">
                  <Mail className="w-5 h-5 text-purple-400" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-white">SMTP Settings</h2>
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Email Notifications</p>
                </div>
                <button type="button" onClick={handleSmtpTest} disabled={!!saving} className="ml-auto btn-secondary text-sm">
                  {saving === 'smtp-test' ? 'Sending…' : 'Send test email'}
                </button>
                <button onClick={handleSaveSmtp} disabled={!!saving} className="btn-orange !py-2 !px-4 text-sm flex items-center gap-2">
                  {saving === 'smtp' ? <span className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" /> : <Save className="w-4 h-4" />}
                  Save
                </button>
              </div>

              <div className="grid grid-cols-2 gap-5">
                <div className="col-span-2 md:col-span-1">
                  <label className="block text-xs font-semibold text-white mb-2">SMTP Host</label>
                  <input type="text" value={smtp.host} onChange={e => setSmtp({ ...smtp, host: e.target.value })}
                    placeholder="smtp.gmail.com" className="input-glass" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-white mb-2">Port</label>
                  <input type="number" value={smtp.port} onChange={e => setSmtp({ ...smtp, port: +e.target.value })}
                    placeholder="587" className="input-glass" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-white mb-2">Username</label>
                  <input type="text" value={smtp.username} onChange={e => setSmtp({ ...smtp, username: e.target.value })}
                    placeholder="you@example.com" className="input-glass" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-white mb-2">Password</label>
                  <input type="password" autoComplete="new-password" value={smtp.password} onChange={e => setSmtp({ ...smtp, password: e.target.value })}
                    placeholder="••••••••" className="input-glass" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-white mb-2">Encryption</label>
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
                <label className="col-span-2 md:col-span-1 block text-xs font-semibold text-white">
                  Sender email
                  <input type="email" value={smtp.sender ?? ''} onChange={e => setSmtp({ ...smtp, sender: e.target.value })}
                    placeholder="Defaults to SMTP username" className="input-glass mt-2" />
                </label>
              </div>
              <p className="mt-3 text-sm text-slate-400">Test emails use the values above without saving. Leave the password blank to use the saved password with the same connection settings.</p>
              <AccessGrantEmails />
            </section>
          </div>
        </div>
      </div>
    </AppLayout>
  );
}
