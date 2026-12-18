'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { LayoutDashboard, Grid, Network, Users, Shield, Activity, Settings, LogOut, HardDrive, Flame, List, Database, Menu, X, BarChart3 } from 'lucide-react';
import ServerLogo from '@/components/branding/ServerLogo';
import { toast } from '@/lib/toast';

const navItems = [
  { href: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
  { href: '/users', icon: Users, label: 'Users' },
  { href: '/tunnels', icon: Network, label: 'Tunnels' },
  { href: '/applications', icon: Grid, label: 'Applications' },
  { href: '/devices', icon: HardDrive, label: 'Devices' },
  { href: '/firewall', icon: Flame, label: 'Firewall' },
  { href: '/policies', icon: Shield, label: 'Policies' },
  { href: '/lists', icon: List, label: 'Reusable Lists' },
  { href: '/buckets', icon: Database, label: 'R2 Storage' },
  { href: '/logs', icon: Activity, label: 'Logs' },
  { href: '/analytics', icon: BarChart3, label: 'Analytics' },
  { href: '/settings', icon: Settings, label: 'Settings' },
];

function Navigation({ rail = false, onNavigate }: { rail?: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const linkLayout = rail ? 'max-xl:justify-center max-xl:px-0' : '';
  const labelLayout = rail ? 'max-xl:sr-only' : undefined;

  function logout() {
    localStorage.removeItem('auth_token');
    onNavigate?.();
    toast.success('Signed out.');
    router.replace('/');
  }

  return (
    <nav aria-label="Main navigation" className="flex flex-1 flex-col gap-1">
      {navItems.map(({ href, icon: Icon, label }) => {
        const active = pathname === href || pathname.startsWith(href + '/');
        return (
          <Link key={href} href={href} onClick={onNavigate} title={rail ? label : undefined} aria-current={active ? 'page' : undefined}
            className={`flex min-h-11 items-center gap-3 rounded-xl border px-4 py-2.5 text-sm font-medium transition-colors ${linkLayout} ${href === '/settings' ? 'mt-auto' : ''} ${
              active
                ? 'border-[#f38020]/20 bg-[#f38020]/10 text-[#f38020] shadow-sm'
                : 'border-transparent text-slate-400 hover:bg-white/5 hover:text-white'
            }`}>
            <Icon aria-hidden className="h-4 w-4 shrink-0" />
            <span className={labelLayout}>{label}</span>
          </Link>
        );
      })}
      <button type="button" onClick={logout} title={rail ? 'Logout' : undefined}
        className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left text-sm text-slate-400 transition-colors hover:bg-red-500/5 hover:text-red-400 ${linkLayout}`}>
        <LogOut aria-hidden className="h-4 w-4 shrink-0" />
        <span className={labelLayout}>Logout</span>
      </button>
    </nav>
  );
}

export default function Sidebar({ serverName, logoUrl }: { serverName?: string; logoUrl?: string }) {
  const [open, setOpen] = useState(false);
  const name = serverName || 'CloudGate';

  useEffect(() => {
    if (!open) return;
    const tablet = window.matchMedia('(min-width: 768px)');
    function closeOnTablet() {
      if (tablet.matches) setOpen(false);
    }
    tablet.addEventListener('change', closeOnTablet);
    return () => tablet.removeEventListener('change', closeOnTablet);
  }, [open]);

  return (
    <>
      <header className="flex shrink-0 items-center gap-3 border-b border-white/8 bg-[#111216] px-3 py-2 md:hidden">
        <ServerLogo src={logoUrl} className="h-9 w-9 rounded-lg" iconClassName="h-5 w-5" />
        <span className="min-w-0 flex-1 truncate text-sm font-bold text-white">{name}</span>
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Trigger aria-label="Open navigation" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/12 text-slate-200 hover:bg-white/8">
            <Menu aria-hidden className="h-5 w-5" />
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
            <Dialog.Popup className="fixed inset-y-0 right-0 z-50 flex w-[min(20rem,90vw)] flex-col overflow-y-auto overscroll-contain border-l border-white/12 bg-[#111216] p-3 shadow-2xl">
              <div className="mb-2 flex shrink-0 items-center justify-between gap-3 border-b border-white/10 pb-2 pl-4">
                <Dialog.Title className="text-sm font-semibold text-white">Navigation</Dialog.Title>
                <Dialog.Close aria-label="Close navigation" className="flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 hover:bg-white/8 hover:text-white">
                  <X aria-hidden className="h-5 w-5" />
                </Dialog.Close>
              </div>
              <Navigation onNavigate={() => setOpen(false)} />
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      </header>
      <aside className="glass-panel my-3 ml-3 hidden w-16 shrink-0 flex-col overflow-y-auto overscroll-contain p-2 hover:translate-y-0 md:flex xl:m-4 xl:mr-0 xl:w-64 xl:p-6">
        <div className="mb-4 flex shrink-0 items-center justify-center gap-3 xl:mb-10 xl:justify-start">
          <ServerLogo src={logoUrl} className="h-10 w-10 rounded-xl" iconClassName="h-6 w-6"
            fallbackClassName="bg-[#f38020] shadow-[0_0_15px_rgba(243,128,32,0.4)]" />
          <div className="min-w-0 max-xl:sr-only">
            <span className="block truncate text-base leading-tight font-bold text-white">{name}</span>
            <span className="text-[10px] text-slate-500">Zero Trust Panel</span>
          </div>
        </div>
        <Navigation rail />
      </aside>
    </>
  );
}
