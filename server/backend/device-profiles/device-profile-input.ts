import { BadRequestException } from '@nestjs/common';
import { isIP } from 'node:net';
import { warpProfileFlags, warpProfileNumbers } from '../shared/device-profile-fields';
import { checkReusableListEntry } from '../shared/reusable-list-entry';
import type { DeviceProfileFallbackDomain, DeviceProfileRoute, DeviceProfileSettings, DeviceProfileType } from '../shared/types';

const generalFields = ['name', 'description', 'enabled', 'match', 'precedence'] as const;
const warpFields = [...Object.keys(warpProfileFlags), ...Object.keys(warpProfileNumbers), 'service_mode_v2', 'tunnel_protocol', 'support_url'];

export const profileFields = [...generalFields, ...warpFields, 'browser_extension_config'] as (keyof DeviceProfileSettings)[];

export function profileObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Enter valid device profile settings.');
  return input as Record<string, unknown>;
}

export function validateProfileSettings(input: unknown, type: DeviceProfileType, isDefault: boolean, creating = false): DeviceProfileSettings {
  const source = profileObject(input);
  const general: readonly string[] = isDefault ? ['description'] : generalFields;
  const allowed = new Set([...general, ...(type === 'warp' ? warpFields : ['browser_extension_config'])]);

  for (const key of Object.keys(source)) {
    if (!allowed.has(key)) throw new BadRequestException(`Setting ${key} is unavailable for this profile.`);
    const value = source[key];
    if (Object.hasOwn(warpProfileFlags, key) || key === 'enabled') {
      if (typeof value !== 'boolean') throw new BadRequestException(`Use on or off for ${key}.`);
    } else if (Object.hasOwn(warpProfileNumbers, key) || key === 'precedence') {
      if (!Number.isSafeInteger(value) || Number(value) < 0) throw new BadRequestException(`Enter a non-negative whole number for ${key}.`);
    }
  }

  const settings: DeviceProfileSettings = { ...source };
  for (const [key, label, max] of [
    ['name', 'profile name', 100], ['description', 'description', 500], ['match', 'targeting expression', 10_000],
    ['tunnel_protocol', 'tunnel protocol', 50], ['support_url', 'support URL', 2048],
  ] as const) {
    if (Object.hasOwn(source, key)) settings[key] = profileText(source[key], label, max);
  }
  if ((creating || Object.hasOwn(source, 'name')) && !settings.name) throw new BadRequestException('Enter a profile name.');
  if (settings.support_url) {
    const help = settings.support_url;
    const checked = /^mailto:/i.test(help) ? checkReusableListEntry('EMAIL', help.slice(7)) : checkReusableListEntry('URL', help);
    if ('error' in checked) throw new BadRequestException('Enter a complete HTTP, HTTPS, or mailto support URL.');
  }
  if (Object.hasOwn(source, 'service_mode_v2')) {
    const { mode, port } = profileObject(source.service_mode_v2);
    const label = profileText(mode, 'WARP service mode', 50);
    if (!label || (port !== undefined && (!Number.isSafeInteger(port) || Number(port) < 1 || Number(port) > 65535))) {
      throw new BadRequestException('Select a WARP service mode and enter a valid proxy port when required.');
    }
    settings.service_mode_v2 = { mode: label, ...(port === undefined ? {} : { port: Number(port) }) };
  }
  if (Object.hasOwn(source, 'browser_extension_config')) {
    const { proxy_enabled, proxy_control } = profileObject(source.browser_extension_config);
    if (typeof proxy_enabled !== 'boolean' || (proxy_control !== 'locked' && proxy_control !== 'unlocked')) {
      throw new BadRequestException('Specify whether the browser proxy is enabled and whether users can turn it off.');
    }
    settings.browser_extension_config = { proxy_enabled, proxy_control };
  } else if (creating && type === 'browser_extension') {
    throw new BadRequestException('Enter browser extension proxy settings.');
  }
  return settings;
}

export function validateProfileRoutes(input: unknown): DeviceProfileRoute[] {
  const keys = new Set<string>();
  return profileEntries(input).map(item => {
    const { address, host, description } = profileObject(item);
    if ((address === undefined) === (host === undefined)) throw new BadRequestException('Enter either one CIDR range or one hostname per route.');
    const rawValue = address ?? host;
    const wildcard = typeof rawValue === 'string' && rawValue.startsWith('*.');
    const checked = checkReusableListEntry(address === undefined ? 'DOMAIN' : 'IP', wildcard ? rawValue.slice(2) : rawValue);
    if ('error' in checked || (address !== undefined && (wildcard || !checked.value.includes('/')))) {
      throw new BadRequestException('Enter a valid CIDR range or hostname for each split tunnel route.');
    }
    const value = (wildcard ? '*.' : '') + checked.value;
    const key = (wildcard ? '*.' : '') + checked.key;
    if (keys.has(key)) throw new BadRequestException(`Split tunnel route ${value} is repeated.`);
    keys.add(key);
    const note = description === undefined ? {} : { description: profileText(description, 'route description', 100) };
    return address === undefined ? { host: value, ...note } : { address: value, ...note };
  });
}

export function validateProfileFallback(input: unknown): DeviceProfileFallbackDomain[] {
  const keys = new Set<string>();
  return profileEntries(input).map(item => {
    const { suffix, dns_server, description } = profileObject(item);
    const host = checkReusableListEntry('DOMAIN', suffix);
    if ('error' in host) throw new BadRequestException('Enter a valid Local Domain Fallback suffix.');
    if (keys.has(host.key)) throw new BadRequestException(`Local Domain Fallback suffix ${host.value} is repeated.`);
    keys.add(host.key);
    if (dns_server !== undefined && (!Array.isArray(dns_server) || dns_server.some(ip => typeof ip !== 'string' || !isIP(ip)))) {
      throw new BadRequestException('Enter valid IPv4 or IPv6 addresses for DNS resolvers.');
    }
    return { suffix: host.value, ...(dns_server?.length ? { dns_server } : {}),
      ...(description === undefined ? {} : { description: profileText(description, 'domain description', 100) }) };
  });
}

function profileEntries(input: unknown): unknown[] {
  if (!Array.isArray(input)) throw new BadRequestException('Provide the complete list of entries.');
  return input;
}

function profileText(value: unknown, label: string, max: number) {
  if (typeof value !== 'string' || value.trim().length > max) throw new BadRequestException(`Enter a valid ${label} of up to ${max} characters.`);
  return value.trim();
}
