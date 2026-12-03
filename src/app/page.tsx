'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { SetupStatus } from '@shared/types';
import { getSetupStatus } from '@/lib/api';
import SetupWizard from '@/components/setup/SetupWizard';

export default function HomePage() {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [attempt, setAttempt] = useState(0);
  const router = useRouter();

  useEffect(() => {
    let active = true;
    async function initialize() {
      try {
        const { data } = await getSetupStatus();
        if (!active || !data.success || !data.result) return;
        setStatus(data.result);
        if (data.result.setupComplete) {
          router.replace(localStorage.getItem('auth_token') ? '/dashboard' : '/login');
        }
      } catch {
        if (active) setStatus(null);
      } finally {
        if (active) setLoading(false);
      }
    }
    initialize();
    return () => { active = false; };
  }, [attempt, router]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="w-10 h-10 rounded-full border-4 border-[#f38020] border-t-transparent animate-spin" />
      </div>
    );
  }

  if (!status) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center gap-4 p-6">
        <p role="alert">Could not check setup status. Make sure CloudGate is running and try again.</p>
        <button className="btn-orange" onClick={() => { setLoading(true); setAttempt(value => value + 1); }}>
          Retry
        </button>
      </main>
    );
  }

  if (!status.setupComplete) return <SetupWizard adminExists={status.adminExists} />;

  return null;
}
