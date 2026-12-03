import { BadRequestException } from '@nestjs/common';
import { isIP } from 'node:net';
import type { CloudflareAppPrivateDestination } from '../cloudflare/cloudflare.types';

export function parseStoredList(value: string | null): string[] {
  if (!value?.trim()) return [];
  try {
    let parsed: unknown = JSON.parse(value);
    if (typeof parsed === 'string' && parsed.trimStart().startsWith('[')) parsed = JSON.parse(parsed);
    if (Array.isArray(parsed)) return [...new Set(parsed.filter(item => typeof item === 'string' && item.trim()))];
    return typeof parsed === 'string' && parsed.trim() ? [parsed] : [];
  } catch {
    return value.trimStart().startsWith('[') ? [] : [value.trim()];
  }
}

export function validateLocalDestination(value: string, type: 'URI' | 'IP') {
  let url: URL;
  try {
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) throw new Error('Missing protocol');
    url = new URL(value);
  } catch {
    throw new BadRequestException('Enter an origin with a protocol, such as http://server:8080.');
  }
  const isSocket = (url.protocol === 'unix:' || url.protocol === 'unix+tls:') && url.pathname.length > 1;
  if (url.username || url.password || ['file:', 'javascript:', 'data:', 'blob:'].includes(url.protocol) || (!url.hostname && !isSocket)) {
    throw new BadRequestException('Enter a valid origin without embedded credentials.');
  }
  if (type === 'IP' && !isIP(url.hostname.replace(/^\[|\]$/g, ''))) {
    throw new BadRequestException('Enter a valid IP address for the origin.');
  }
}

export function getPrivateAccessDestination(value: string): CloudflareAppPrivateDestination {
  validateLocalDestination(value, 'URI');
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || /^(?:127\.|0\.0\.0\.0$)/.test(host) || host === '::1' || host === '::') {
    throw new BadRequestException('Enter a private hostname or IP that Cloudflare can route to, such as https://wiki.internal:443.');
  }
  const defaultPorts: Record<string, string> = { 'http:': '80', 'https:': '443', 'ssh:': '22', 'rdp:': '3389', 'smb:': '445' };
  const port = url.port || defaultPorts[url.protocol];
  if (!port || Number(port) < 1 || Number(port) > 65535) throw new BadRequestException('Specify a valid port for the Cloudflare Access destination.');
  const ipVersion = isIP(host);
  if (!ipVersion && !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new BadRequestException('Enter a valid private hostname or IP for Cloudflare Access.');
  }
  if (!ipVersion && url.protocol !== 'https:') {
    throw new BadRequestException('Use an HTTPS hostname or a private IP address for the Cloudflare Access destination.');
  }
  return { type: 'private', port_range: port, ...(ipVersion ? { cidr: `${host}/${ipVersion === 4 ? 32 : 128}` } : { hostname: host }) };
}
