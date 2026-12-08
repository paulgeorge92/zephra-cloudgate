export const settingsTabLabels = {
  general: 'General',
  cloudflare: 'Cloudflare',
  notifications: 'Notifications',
  updates: 'Updates',
} as const;

export type SettingsTab = keyof typeof settingsTabLabels;

export const settingsTabs = Object.keys(settingsTabLabels) as SettingsTab[];

export function readSettingsTab(value: unknown): SettingsTab {
  return settingsTabs.find(tab => tab === value) ?? 'general';
}

export function settingsTabUrl(href: string, tab: SettingsTab) {
  const url = new URL(href);
  url.searchParams.set('tab', tab);
  return url;
}
