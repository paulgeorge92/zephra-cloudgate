import { BadRequestException } from '@nestjs/common';
import type { CloudflareDNSRecord, CloudflareZone } from '../cloudflare/cloudflare.types';

export function storedHostname(value: string) {
  return value.trim().replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0].replace(/\.$/, '').toLowerCase();
}

export function hostname(value: unknown) {
  const host = typeof value === 'string' ? storedHostname(value) : '';
  if (typeof value !== 'string' || !/^(?:https?:\/\/)?[^/:?#]+\/?$/i.test(value.trim()) || host.length > 253 || !host.includes('.') ||
      !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new BadRequestException('Enter valid public hostnames without paths, ports, or wildcards.');
  }
  return host;
}

export function zoneFor(host: string, zones: CloudflareZone[]) {
  return zones.filter(zone => {
    const name = storedHostname(zone.name);
    return host === name || host.endsWith('.' + name);
  }).sort((a, b) => storedHostname(b.name).length - storedHostname(a.name).length)[0];
}

export function pointsToTunnel(record?: CloudflareDNSRecord, tunnelId?: string) {
  if (!tunnelId || record?.type !== 'CNAME' || !record.content) return false;
  const target = record.content.trim().replace(/\.$/, '').toLowerCase();
  return target === tunnelId.toLowerCase() + '.cfargotunnel.com' || target === tunnelId.toLowerCase() + '.fed-cfargotunnel.com';
}

export function applicationDnsComment(applicationId: string) {
  return `CloudGate application ${applicationId}`;
}

export function ownsApplicationDnsRecord(record: CloudflareDNSRecord, applicationId: string, savedIds: Set<string>) {
  return record.type === 'CNAME' && savedIds.has(record.id) && record.comment === applicationDnsComment(applicationId);
}
