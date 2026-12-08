'use client';

import { Save, Server, ShieldCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import ServerLogoFields from '@/components/branding/ServerLogoFields';
import { getMe, getServerProfile, saveServerProfile, updateAdminProfile } from '@/lib/api';
import { toast } from '@/lib/toast';
import type { ServerProfile } from '@shared/types';
import { SettingsCardHeader, SettingsResource, settingsActions, settingsCard } from './SettingsCard';
import WeatherLocationSettings from './WeatherLocationSettings';

export default function GeneralSettings({ active }: { active: boolean }) {
  return <div className="grid gap-5 lg:grid-cols-2">
    <section id="server" aria-labelledby="server-settings-heading" className={settingsCard}>
      <SettingsCardHeader id="server-settings-heading" title="Server Profile" icon={Server} accent="border-blue-400/20 bg-blue-400/10 text-blue-300" />
      <SettingsResource load={getServerProfile} subject="the server profile">
        {profile => <ServerProfileForm profile={profile} />}
      </SettingsResource>
    </section>
    <section id="account" aria-labelledby="admin-settings-heading" className={settingsCard}>
      <SettingsCardHeader id="admin-settings-heading" title="Admin Account" icon={ShieldCheck} accent="border-emerald-400/20 bg-emerald-400/10 text-emerald-300" />
      <SettingsResource load={getMe} subject="the admin account">
        {user => user?.role === 'ADMIN' ? <AdminAccountForm email={user.email} /> : <p role="alert" className="text-sm text-amber-200">Could not load the admin account.</p>}
      </SettingsResource>
    </section>
    <WeatherLocationSettings active={active} />
  </div>;
}

function ServerProfileForm({ profile }: { profile: ServerProfile | null }) {
  const [draft, setDraft] = useState<ServerProfile>(profile ?? { name: '', logoUrl: '', website: '', description: '' });
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const { data } = await saveServerProfile(draft, logoFile);
      if (!data.success || !data.result) throw new Error(data.message || 'Failed to update the server profile.');
      setDraft(data.result);
      setLogoFile(null);
      toast.success('Server profile updated successfully.');
      window.dispatchEvent(new CustomEvent('server-branding-updated'));
    } catch (error) {
      toast.failure(error, 'Failed to update the server profile.');
    } finally {
      setSaving(false);
    }
  }

  return <form onSubmit={save} className="flex flex-1 flex-col">
    <fieldset disabled={saving} className="min-w-0 space-y-4">
      <label className="grid gap-1.5 text-sm font-medium text-white">
        Instance Name
        <input value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="Zephra Cloud" className="input-glass" />
      </label>
      <ServerLogoFields url={draft.logoUrl} file={logoFile} onChange={(logoUrl, file) => {
        setDraft(current => ({ ...current, logoUrl }));
        setLogoFile(file);
      }} />
      <label className="grid gap-1.5 text-sm font-medium text-white">
        Website <span className="sr-only">(optional)</span>
        <input value={draft.website ?? ''} onChange={event => setDraft({ ...draft, website: event.target.value })} placeholder="https://example.com" className="input-glass" />
      </label>
      <label className="grid gap-1.5 text-sm font-medium text-white">
        Description
        <textarea value={draft.description ?? ''} onChange={event => setDraft({ ...draft, description: event.target.value })} placeholder="My home server" className="input-glass min-h-20" />
      </label>
    </fieldset>
    <div className={settingsActions}>
      <button type="submit" disabled={saving} className="btn-orange text-sm disabled:opacity-50">
        <Save aria-hidden="true" className="size-4" /> {saving ? 'Saving…' : 'Save profile'}
      </button>
    </div>
  </form>;
}

function AdminAccountForm({ email }: { email: string }) {
  const router = useRouter();
  const [savedEmail, setSavedEmail] = useState(email);
  const [draft, setDraft] = useState({ email, currentPassword: '', password: '', confirm: '' });
  const [saving, setSaving] = useState(false);
  const address = draft.email.trim().toLowerCase();
  const changed = address !== savedEmail || !!draft.password || !!draft.confirm;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !changed) return;
    if (draft.password !== draft.confirm) {
      toast.error('Passwords do not match.');
      return;
    }
    if (draft.password && (draft.password.length < 8 || new TextEncoder().encode(draft.password).length > 72)) {
      toast.error('Use a password with at least 8 characters and at most 72 UTF-8 bytes.');
      return;
    }
    setSaving(true);
    try {
      const { data } = await updateAdminProfile({
        currentPassword: draft.currentPassword,
        ...(address !== savedEmail && { email: address }),
        ...(draft.password && { password: draft.password }),
      });
      if (!data.success || !data.result) throw new Error(data.message || 'Failed to update the admin account.');
      const updated = data.result.user.email;
      setSavedEmail(updated);
      setDraft({ email: updated, currentPassword: '', password: '', confirm: '' });
      if (data.result.signInRequired) {
        toast.success('Admin account updated. Sign in again to continue.');
        localStorage.removeItem('auth_token');
        router.replace('/login');
        return;
      }
      toast.success('Admin account updated successfully.');
    } catch (error) {
      toast.failure(error, 'Failed to update the admin account.');
    } finally {
      setSaving(false);
    }
  }

  return <form onSubmit={save} className="flex flex-1 flex-col">
    <fieldset disabled={saving} className="min-w-0 space-y-4">
      <label className="grid gap-1.5 text-sm font-medium text-white">
        Admin Email
        <input type="email" required autoComplete="username" value={draft.email} onChange={event => setDraft({ ...draft, email: event.target.value })} className="input-glass" />
      </label>
      <label className="grid gap-1.5 text-sm font-medium text-white">
        Current Password
        <input type="password" required autoComplete="current-password" value={draft.currentPassword} onChange={event => setDraft({ ...draft, currentPassword: event.target.value })}
          placeholder="Required for account changes" className="input-glass" />
      </label>
      <label className="grid gap-1.5 text-sm font-medium text-white">
        New Password
        <input type="password" autoComplete="new-password" value={draft.password} onChange={event => setDraft({ ...draft, password: event.target.value })}
          placeholder="Leave blank to keep current" className="input-glass" />
      </label>
      <label className="grid gap-1.5 text-sm font-medium text-white">
        Confirm Password
        <input type="password" autoComplete="new-password" value={draft.confirm} onChange={event => setDraft({ ...draft, confirm: event.target.value })}
          placeholder="Confirm new password" className="input-glass" />
      </label>
      {draft.password && <p className="text-sm text-slate-400">Changing your password signs you out on all devices.</p>}
    </fieldset>
    <div className={settingsActions}>
      <button type="submit" disabled={saving || !changed} className="btn-orange text-sm disabled:opacity-50">
        <Save aria-hidden="true" className="size-4" /> {saving ? 'Saving…' : 'Save changes'}
      </button>
    </div>
  </form>;
}
