'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Sidebar from '@/components/layout/Sidebar';
import { getMe, getServerProfile, getSetupStatus } from '@/lib/api';

function sessionExpiry(token: string): number | undefined {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(payload)) as { exp?: number };
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

export default function AppLayout({ children, compactNavigation = false }: { children: React.ReactNode; compactNavigation?: boolean }) {
  const [ready, setReady] = useState(false);
  const [serverName, setServerName] = useState('CloudGate');
  const [serverLogo, setServerLogo] = useState('');
  const router = useRouter();

  useEffect(() => {
    const token = localStorage.getItem('auth_token');
    if (!token) { router.replace('/login'); return; }
    let active = true;
    let brandingRequest = 0;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const signOut = () => {
      const current = localStorage.getItem('auth_token');
      if (!active || (current && current !== token)) return;
      localStorage.removeItem('auth_token');
      router.replace('/login');
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === 'auth_token' && event.newValue === null) signOut();
    };

    const fetchBranding = async () => {
      const request = ++brandingRequest;
      try {
        const res = await getServerProfile();
        if (active && request === brandingRequest && res.data.success) {
          setServerName(res.data.result?.name || '');
          setServerLogo(res.data.result?.logoUrl || '');
        }
      } catch (err) {
        console.error('Failed to fetch branding:', err);
      }
    };
    getSetupStatus()
      .then(async ({ data }) => {
        if (!active) return;
        if (!data.result?.setupComplete) {
          router.replace('/');
          return;
        }
        await getMe();
        if (!active) return;
        const expiresAt = sessionExpiry(token);
        if (expiresAt !== undefined) {
          expiryTimer = setTimeout(signOut, Math.max(0, expiresAt - Date.now()));
        }
        fetchBranding(); // Initial fetch
        setReady(true);
      })
      .catch(signOut);

    // Add event listener for branding updates
    window.addEventListener('server-branding-updated', fetchBranding);
    window.addEventListener('storage', handleStorage);

    // Cleanup function to remove the event listener
    return () => {
      active = false;
      clearTimeout(expiryTimer);
      window.removeEventListener('server-branding-updated', fetchBranding);
      window.removeEventListener('storage', handleStorage);
    };
  }, [router]); // router is a dependency because it's used in the effect

  if (!ready) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="w-10 h-10 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen antialiased">
      <Sidebar serverName={serverName} logoUrl={serverLogo} compact={compactNavigation} />
      <main className={compactNavigation ? 'min-w-0 flex-1 overflow-y-auto p-3 max-md:h-dvh md:p-6' : 'flex-1 p-6 overflow-y-auto'}>{children}</main>
    </div>
  );
}
