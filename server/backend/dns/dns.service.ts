import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ApplicationEditService } from '../applications/application-edit.service';
import { parseStoredList } from '../applications/application-fields';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { PrismaService } from '../prisma.service';
import { ApplicationExposureTypeEnum as Exposure, type ApplicationDnsRecord, type ApplicationDnsRevision, type ApplicationDnsSource,
  type ApplicationDnsTarget, type CreateApplicationDns, type DeleteApplicationDns, type UpdateApplicationDns } from '../shared/types';
import { hostname, ownsApplicationDnsRecord, pointsToTunnel, storedHostname, zoneFor } from './application-dns';

@Injectable()
export class DnsService {
  constructor(private readonly db: PrismaService, private readonly cloudflare: CloudflareService, private readonly edit: ApplicationEditService) {}

  async lookup(applicationId: string) {
    const app = await this.application(applicationId);
    const hosts = [...new Set(parseStoredList(app.publicUrl).map(storedHostname).filter(Boolean))];
    const lookup = { applicationId: app.id, updatedAt: app.updatedAt.toISOString() };
    if (!hosts.length) return { ...lookup, records: [] };
    const [zones, others] = await Promise.all([
      this.cloudflare.getZones(true).catch(() => null),
      this.db.application.findMany({ where: { id: { not: app.id } }, select: { id: true, name: true, publicUrl: true, dnsRecordId: true } }),
    ]);
    const borrowedHosts = new Set(parseStoredList(app.sharedPublicHostnames).map(storedHostname));
    const references = others.map(other => ({ id: other.id, name: other.name,
      hosts: parseStoredList(other.publicUrl).map(storedHostname), ids: parseStoredList(other.dnsRecordId) }));
    const ownedIds = new Set(parseStoredList(app.dnsRecordId));
    const tunnels = parseStoredList(app.tunnelId);
    const records = await Promise.all(hosts.map(async (host): Promise<ApplicationDnsRecord> => {
      const entry = { hostname: host, ownership: 'UNVERIFIED' as const };
      if (!zones?.success) return { ...entry, reason: 'Cloudflare DNS zones are unavailable.' };
      const zone = zoneFor(host, zones.result);
      if (!zone) return { ...entry, reason: 'No matching Cloudflare DNS zone was found.' };
      const zoned = { ...entry, zoneId: zone.id, zoneName: zone.name };
      const dns = await this.cloudflare.getDnsRecords(zone.id, host).catch(() => null);
      if (!dns?.success) return { ...zoned, reason: 'Cloudflare DNS records are unavailable.' };
      const matches = dns.result.filter(record => storedHostname(record.name) === host);
      if (matches.length !== 1) return { ...zoned, reason: matches.length ? 'Multiple records match this hostname.' : 'No record matches this hostname.' };
      const [record] = matches;
      const live = { ...zoned, recordId: record.id, target: record.content };
      if (!tunnels.some(tunnel => pointsToTunnel(record, tunnel))) return { ...live, reason: 'The record does not point to a tunnel linked to this application.' };
      const sharedWith = references.filter(other => other.hosts.includes(host) || other.ids.includes(record.id))
        .map(({ id, name }) => ({ id, name }));
      if (borrowedHosts.has(host) || sharedWith.length) return { ...live, ownership: 'SHARED', sharedWith };
      if (ownsApplicationDnsRecord(record, app.id, ownedIds)) return { ...live, ownership: 'OWNED' };
      return { ...live, reason: 'The saved DNS ID or CloudGate ownership comment could not be verified.' };
    }));
    return { ...lookup, records };
  }

  async create(input: CreateApplicationDns) {
    const { app, hosts, tunnelId } = await this.forChange(input);
    const target = dnsTarget(input);
    if (target.tunnelId !== tunnelId) throw new BadRequestException('Select the existing application tunnel when adding a DNS record.');
    if (hosts.includes(target.name)) throw new ConflictException('This hostname is already linked to the application.');
    const saved = await this.edit.update(app.id, { expectedUpdatedAt: input.expectedUpdatedAt, publicUrl: [...hosts, target.name] }, { target });
    return { applicationId: saved.id, updatedAt: saved.updatedAt.toISOString() };
  }

  async update(input: UpdateApplicationDns) {
    const { app, hosts, tunnelId } = await this.forChange(input);
    requireConfirmation(input.confirmRoutingChange);
    const source = dnsSource(input.source);
    const target = dnsTarget(input.target);
    if (!hosts.includes(source.name)) throw new ConflictException('This hostname is no longer linked to the application.');
    if (source.name === target.name && tunnelId === target.tunnelId) throw new BadRequestException('Choose a new hostname or tunnel.');
    const saved = await this.edit.update(app.id, {
      expectedUpdatedAt: input.expectedUpdatedAt, publicUrl: hosts.map(host => host === source.name ? target.name : host),
      tunnelId: target.tunnelId, confirmRoutingChange: true,
    }, { source, target });
    return { applicationId: saved.id, updatedAt: saved.updatedAt.toISOString() };
  }

  async delete(input: DeleteApplicationDns) {
    const { app, hosts } = await this.forChange(input);
    requireConfirmation(input.confirmRoutingChange);
    const source = dnsSource(input);
    if (!hosts.includes(source.name)) throw new ConflictException('This hostname is no longer linked to the application.');
    if (hosts.length === 1) throw new BadRequestException('To remove the last public hostname, change the application exposure or delete the application.');
    const saved = await this.edit.update(app.id, {
      expectedUpdatedAt: input.expectedUpdatedAt, publicUrl: hosts.filter(host => host !== source.name), confirmRoutingChange: true,
    }, { source });
    return { applicationId: saved.id, updatedAt: saved.updatedAt.toISOString() };
  }

  private async application(applicationId: string) {
    const app = await this.db.application.findUnique({ where: { id: identifier(applicationId, 'application') } });
    if (!app) throw new NotFoundException('Application not found.');
    return app;
  }

  private async forChange(input: ApplicationDnsRevision) {
    if (typeof input?.expectedUpdatedAt !== 'string') throw new BadRequestException('Reload the application to confirm its current revision.');
    const app = await this.application(input.applicationId);
    if (input.expectedUpdatedAt !== app.updatedAt.toISOString()) throw new ConflictException('This application changed. Reload before changing DNS.');
    if (app.exposureType !== Exposure.PUBLIC && app.exposureType !== Exposure.PUBLIC_WITH_ACCESS) {
      throw new BadRequestException('Set the application exposure in Edit Application before managing public DNS.');
    }
    const tunnels = parseStoredList(app.tunnelId);
    if (tunnels.length !== 1) throw new ConflictException('The application needs a single confirmed tunnel mapping.');
    return { app, hosts: parseStoredList(app.publicUrl).map(storedHostname), tunnelId: tunnels[0] };
  }
}

function identifier(value: unknown, label: string) {
  if (typeof value !== 'string' || !/^[\w-]{1,64}$/.test(value)) throw new BadRequestException(`Choose a valid ${label}.`);
  return value;
}

function dnsSource(input?: ApplicationDnsSource): ApplicationDnsSource {
  return { name: hostname(input?.name), zoneId: identifier(input?.zoneId, 'zone'), recordId: identifier(input?.recordId, 'DNS record') };
}

function dnsTarget(input?: ApplicationDnsTarget): ApplicationDnsTarget {
  return { name: hostname(input?.name), zoneId: identifier(input?.zoneId, 'zone'), tunnelId: identifier(input?.tunnelId, 'tunnel') };
}

function requireConfirmation(confirmed: unknown) {
  if (confirmed !== true) throw new BadRequestException('Confirm that you want to change the public routing before saving.');
}
