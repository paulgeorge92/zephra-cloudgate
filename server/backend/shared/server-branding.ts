export const SERVER_LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const SERVER_LOGO_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

const managedLogoFilename = /^logo-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.webp$/;
const legacyLogoFilename = /^logo-\d+-\d+\.(?:png|jpe?g|webp|gif|ico)$/i;

export function isLegacyLogoFilename(filename: string) {
  return legacyLogoFilename.test(filename);
}

export function isServerLogoFilename(filename: string) {
  return managedLogoFilename.test(filename) || isLegacyLogoFilename(filename);
}

export function serverLogoFilename(url?: string) {
  const filename = url?.startsWith('/uploads/') ? url.slice('/uploads/'.length) : '';
  return isServerLogoFilename(filename) ? filename : undefined;
}

export function normalizeServerLogoUrl(value: string): string | undefined {
  const input = value.trim().replace(/^undefined(?=\/uploads\/)/, '');
  if (!input || serverLogoFilename(input)) return input;
  if (/^\/(?!\/)[^\s\\]*$/.test(input)) {
    const url = new URL(input, 'https://cloudgate.invalid');
    return url.pathname.startsWith('/uploads/') ? undefined : input;
  }
  if (!/^https?:\/\//i.test(input)) return undefined;
  try {
    const url = new URL(input);
    return !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}
