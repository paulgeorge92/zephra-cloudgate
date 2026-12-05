import type { ReusableListType } from './types';

export const reusableListTypes: readonly ReusableListType[] = ['DOMAIN', 'EMAIL', 'IP', 'URL', 'DEVICE', 'SERIAL', 'CATEGORY', 'LOCATION', 'AAGUID'];

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DEVICE_ID = /^[0-9a-f]{32}$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/i;

function hostname(value: string) {
  if (/[\s*%:/?#@\\\[\]]/.test(value) || /^[\d.]+$/.test(value)) return;
  try {
    const host = new URL('http://' + value).hostname.replace(/\.$/, '');
    if (host.length <= 253 && host.split('.').every(label => HOST_LABEL.test(label))) return host;
  } catch { /* Invalid hostname */ }
}

function ipKey(input: string) {
  const [address, prefix, extra] = input.split('/');
  if (extra !== undefined || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))) return;
  if (address.includes(':')) {
    if (!/^[\da-f:.]+$/i.test(address) || (prefix !== undefined && +prefix > 128)) return;
    try {
      const addressValue = new URL('http://[' + address + ']').hostname.slice(1, -1);
      const [start, end] = addressValue.split('::');
      const head = start ? start.split(':') : [];
      const tail = end ? end.split(':') : [];
      const parts = end === undefined ? head : [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
      const bytes = BigInt('0x' + parts.map(part => part.padStart(4, '0')).join(''));
      const length = prefix === undefined ? 128 : +prefix;
      return `v6:${bytes >> BigInt(128 - length)}/${length}`;
    } catch { return; }
  }
  const parts = address.split('.');
  if (parts.length !== 4 || parts.some(part => !/^(?:0|[1-9][0-9]{0,2})$/.test(part) || +part > 255) ||
      (prefix !== undefined && +prefix > 32)) return;
  const bytes = parts.reduce((number, part) => number * 256 + +part, 0);
  const length = prefix === undefined ? 32 : +prefix;
  return `v4:${Math.floor(bytes / 2 ** (32 - length))}/${length}`;
}

function urlKey(value: string) {
  if (!/^https?:\/\/[^\s/?#]+/i.test(value) || /[\s\\]/.test(value)) return;
  try {
    const url = new URL(value);
    if (url.username || url.password) return;
    return url.origin + url.pathname.replace(/\/+$/, '') + url.search + url.hash;
  } catch { return; }
}

export function checkReusableListEntry(type: ReusableListType, input: unknown): { value: string; key: string } | { error: string } {
  if (typeof input !== 'string' || CONTROL.test(input) || !input.trim()) return { error: 'Enter a value on one line.' };
  const value = input.trim();
  switch (type) {
    case 'DOMAIN': {
      const key = hostname(value);
      return key ? { value, key } : { error: 'Enter an exact hostname without a wildcard, protocol, port, or path.' };
    }
    case 'EMAIL': {
      const [local, domain, extra] = value.split('@');
      const host = domain && hostname(domain);
      return extra === undefined && host && host.includes('.') && local.length <= 64 && value.length <= 254 &&
        /^[^.\s<>(),;:\\"\[\]]+(?:\.[^.\s<>(),;:\\"\[\]]+)*$/.test(local)
        ? { value, key: local.toLowerCase() + '@' + host } : { error: 'Enter an email address such as user@example.com.' };
    }
    case 'IP': {
      const key = ipKey(value);
      return key ? { value, key } : { error: 'Enter an IPv4 or IPv6 address or CIDR range.' };
    }
    case 'URL': {
      const key = urlKey(value);
      return key ? { value, key } : { error: 'Enter a complete HTTP or HTTPS URL without credentials.' };
    }
    case 'DEVICE':
      return UUID.test(value) || DEVICE_ID.test(value) ? { value, key: value.replaceAll('-', '').toLowerCase() } : { error: 'Enter the device UUID with or without hyphens.' };
    case 'AAGUID': {
      if (!UUID.test(value) && !DEVICE_ID.test(value)) return { error: 'Enter a 32-digit hexadecimal authenticator ID.' };
      const aaguid = value.replaceAll('-', '').toLowerCase();
      return { value: aaguid, key: aaguid };
    }
    default:
      // Serial numbers and provider-specific values are kept as supplied.
      return { value, key: value };
  }
}

export function reusableListEntryKey(type: ReusableListType, value: string) {
  const checked = checkReusableListEntry(type, value);
  return 'key' in checked ? checked.key : value;
}
