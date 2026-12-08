'use client';

import { Tabs } from '@base-ui/react/tabs';
import { Bell, Cloud, Download, Settings } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import AppLayout from '@/components/layout/AppLayout';
import AppUpdates from '@/components/settings/AppUpdates';
import CloudflareSettings from '@/components/settings/CloudflareSettings';
import GatewayLogSettings from '@/components/settings/GatewayLogSettings';
import GeneralSettings from '@/components/settings/GeneralSettings';
import NotificationSettings from '@/components/settings/NotificationSettings';
import { readSettingsTab, settingsTabLabels, settingsTabs, settingsTabUrl, type SettingsTab } from './settings-tabs';

const tabIcons = { general: Settings, cloudflare: Cloud, notifications: Bell, updates: Download };

function SettingsTabs() {
  const search = useSearchParams();
  const tab = readSettingsTab(search.get('tab'));
  const [visited, setVisited] = useState<SettingsTab[]>([tab]);
  const tabBar = useRef<HTMLDivElement>(null);
  // Keep visited forms in memory, including when the tab changes through browser history.
  if (!visited.includes(tab)) setVisited([...visited, tab]);

  useEffect(() => {
    tabBar.current?.closest('main')?.scrollTo({ top: 0 });
  }, [tab]);

  const panels = {
    general: <GeneralSettings />,
    cloudflare: <div className="grid gap-5 lg:grid-cols-2"><CloudflareSettings /><GatewayLogSettings /></div>,
    notifications: <NotificationSettings active={tab === 'notifications'} />,
    updates: <AppUpdates />,
  };

  return (
    <Tabs.Root value={tab} onValueChange={value => {
      const next = readSettingsTab(value);
      if (next !== tab) window.history.pushState(null, '', settingsTabUrl(window.location.href, next));
    }}>
      <div ref={tabBar} className="sticky top-0 z-20 mb-5 rounded-xl border border-white/12 bg-[#100e0d]/95 p-1 shadow-sm backdrop-blur-xl sm:mb-7">
        <Tabs.List aria-label="Settings sections" className="grid grid-cols-2 gap-1 sm:flex sm:flex-wrap" activateOnFocus={false}>
          {settingsTabs.map(id => {
            const Icon = tabIcons[id];
            return <Tabs.Tab key={id} value={id}
              className="relative flex min-w-0 items-center gap-2 overflow-hidden rounded-lg border border-transparent px-2.5 py-2.5 text-left text-xs font-medium text-slate-300 transition-colors hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-orange-400 data-active:border-orange-400/30 data-active:bg-orange-500/15 data-active:text-orange-300 data-active:hover:text-orange-300 data-active:after:absolute data-active:after:inset-x-0 data-active:after:bottom-0 data-active:after:h-0.5 data-active:after:bg-orange-400 sm:gap-2.5 sm:px-4 sm:text-sm lg:min-w-36 lg:justify-center lg:py-3">
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              {settingsTabLabels[id]}
            </Tabs.Tab>;
          })}
        </Tabs.List>
      </div>
      {settingsTabs.map(id => (
        <Tabs.Panel key={id} value={id} keepMounted>
          {visited.includes(id) && panels[id]}
        </Tabs.Panel>
      ))}
    </Tabs.Root>
  );
}

export default function SettingsPage() {
  return (
    <AppLayout compactNavigation>
      <div className="mx-auto w-full max-w-7xl pb-5">
        <header className="mb-5 sm:mb-7">
          <h1 className="mb-1 text-3xl font-bold tracking-tight text-white sm:text-4xl">Settings</h1>
          <p className="text-sm text-slate-400 sm:text-base">Manage your server identity, Cloudflare integration, notifications, and updates.</p>
        </header>
        <Suspense fallback={<p role="status" className="text-sm text-slate-400">Loading Settings…</p>}>
          <SettingsTabs />
        </Suspense>
      </div>
    </AppLayout>
  );
}
