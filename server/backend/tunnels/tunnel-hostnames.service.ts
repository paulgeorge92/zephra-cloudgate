import { BadGatewayException, BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Application } from '@prisma/client';
import { parseStoredList, validateLocalDestination } from '../applications/application-fields';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication, CloudflareDNSRecord, CloudflareResponse, CloudflareTunnelConfig } from '../cloudflare/cloudflare.types';
import { PrismaService } from '../prisma.service';
import { logServerError } from '../shared/server-logging';
import { ApplicationExposureTypeEnum as Exposure, type ConfirmTunnelHostnameChange, type TunnelHostnameChange, type TunnelHostnamePreview } from '../shared/types';

type TunnelConfig = CloudflareTunnelConfig['config'];
type DnsChange = { hostname: string; zoneId: string; record: CloudflareDNSRecord };
type DnsPlan = { remove?: DnsChange; create?: { hostname: string; zoneId: string; target: string }; originalZoneId?: string; externalRecord?: boolean };
type AccessChange = { id: string; zoneId?: string; before: CloudflareAccessApplication; after: CloudflareAccessApplication | null };
type Undo = () => Promise<void>;

@Injectable()
export class TunnelHostnamesService {
  private readonly changingTunnels = new Set<string>();
  private readonly changingAccessApps = new Set<string>();

  constructor(private readonly prisma: PrismaService, private readonly cloudflare: CloudflareService) {}

  async preview(id: string, input: TunnelHostnameChange): Promise<TunnelHostnamePreview> {
    return (await this.plan(id, input)).preview;
  }

  async apply(id: string, input: ConfirmTunnelHostnameChange): Promise<void> {
    if (!input || typeof input.confirmation !== 'string' || !Array.isArray(input.deleteApplicationIds) ||
        input.deleteApplicationIds.some(appId => typeof appId !== 'string')) {
      throw new BadRequestException('Review the affected applications before applying the hostname change.');
    }
    if (this.changingTunnels.has(id)) throw new ConflictException('A hostname change is already running for this tunnel.');
    this.changingTunnels.add(id);
    try {
      const plan = await this.plan(id, input);
      if (input.confirmation !== plan.preview.confirmation) {
        throw new ConflictException('The hostname, DNS, or an affected CloudGate or Access app changed. Review the impact again.');
      }
      const deleteIds = new Set(input.deleteApplicationIds);
      const eligible = new Set(plan.preview.applications.filter(app => app.canDelete).map(app => app.id));
      if ([...deleteIds].some(appId => !eligible.has(appId))) {
        throw new BadRequestException('Only applications losing their sole hostname can be deleted here.');
      }
      const accessIds = plan.access.map(change => change.id);
      if (accessIds.some(appId => this.changingAccessApps.has(appId))) {
        throw new ConflictException('Another hostname change is updating an affected Access app. Review the impact again.');
      }
      accessIds.forEach(appId => this.changingAccessApps.add(appId));
      try {
        await this.execute(id, plan, deleteIds);
      } finally {
        accessIds.forEach(appId => this.changingAccessApps.delete(appId));
      }
    } finally {
      this.changingTunnels.delete(id);
    }
  }

  private async plan(id: string, input: TunnelHostnameChange) {
    if (!/^[\w-]{1,64}$/.test(id) || !input || !['edit', 'delete'].includes(input.action) ||
        typeof input.rule?.service !== 'string' || (input.rule.path !== undefined && typeof input.rule.path !== 'string')) {
      throw new BadRequestException('Choose a valid tunnel hostname rule.');
    }
    const hostname = publicHostname(input.rule.hostname);
    const before = await cloudflareResult('read tunnel configuration', () => this.cloudflare.getTunnelConfig(id));
    if (before?.source === 'local' || !Array.isArray(before?.config?.ingress)) {
      throw new ConflictException('This tunnel needs a readable, remotely managed ingress configuration.');
    }
    const ingress = before.config.ingress;
    if (!ingress.length || ingress[ingress.length - 1].hostname) throw new ConflictException('The tunnel is missing its catch-all rule.');
    const matches = ingress.filter(rule => savedHostname(rule.hostname) === hostname &&
      (rule.path || '') === (input.rule.path || '') && rule.service === input.rule.service);
    if (!matches.length) throw new NotFoundException('This hostname rule no longer exists. Reload the tunnel.');
    if (input.action === 'edit' && matches.length !== 1) throw new ConflictException('The tunnel contains duplicate copies of this hostname rule.');
    const selected = matches[0];
    const siblings = ingress.some(rule => rule !== selected && savedHostname(rule.hostname) === hostname);
    let replacement: typeof selected | undefined;
    if (input.action === 'edit') {
      const nextHostname = publicHostname(input.replacement?.hostname);
      const service = typeof input.replacement?.service === 'string' ? input.replacement.service.trim() : '';
      if (!/^(?:(?:https?|tcp|ssh|rdp|smb):\/\/|unix(?:\+tls)?:\/)/i.test(service)) {
        throw new BadRequestException('Enter an origin using a supported tunnel protocol.');
      }
      validateLocalDestination(service.replace(/^(unix(?:\+tls)?:)\/(?!\/)/i, '$1///'), 'URI');
      replacement = { ...selected, hostname: nextHostname, service };
      if (nextHostname === hostname && service === selected.service) throw new BadRequestException('Change the hostname or origin before reviewing.');
      if (nextHostname !== hostname && (siblings || ingress.some(rule => savedHostname(rule.hostname) === nextHostname))) {
        throw new ConflictException('This rename conflicts with another ingress rule. Review the original and replacement hostname rules in Cloudflare.');
      }
      const earlierRules = ingress.slice(0, ingress.indexOf(selected));
      if (nextHostname !== hostname && earlierRules.some(rule => !rule.hostname || wildcardMatches(rule.hostname, nextHostname))) {
        throw new ConflictException('An earlier ingress rule would intercept the replacement hostname.');
      }
    }
    const renamed = !!replacement && replacement.hostname !== hostname;
    const removesHostname = input.action === 'delete' || renamed;
    const nextIngress = input.action === 'delete'
      ? ingress.filter(rule => savedHostname(rule.hostname) !== hostname)
      : ingress.map(rule => rule === selected ? replacement! : rule);
    const after: TunnelConfig = { ...before.config, ingress: nextIngress };
    const rows = await this.prisma.application.findMany({ orderBy: { id: 'asc' } });
    const apps = affectedApplications(rows, hostname);
    if (apps.some(({ row }) => row.deletionProgress)) {
      throw new ConflictException('Finish the pending application deletion before changing this hostname.');
    }
    const newHostname = renamed ? replacement?.hostname : undefined;
    const dns: DnsPlan = removesHostname ? await this.planDns(id, hostname, newHostname) : {};
    if (newHostname) {
      const appIds = new Set(apps.map(app => app.row.id));
      if (affectedApplications(rows, newHostname).some(app => !appIds.has(app.row.id))) {
        throw new ConflictException('The replacement hostname is already linked to a different CloudGate application.');
      }
      const zones = [...new Set([dns.originalZoneId, dns.create?.zoneId].filter((zone): zone is string => !!zone))];
      await this.verifyAccess(hostname, newHostname, zones, apps);
    }
    const access = input.action === 'delete' ? await this.planAccessRemoval(hostname, dns.originalZoneId) : [];
    if (access.length && dns.externalRecord) {
      throw new ConflictException('This hostname has DNS pointing outside this tunnel. Review the DNS record before removing its Access coverage.');
    }
    const deletedAccessIds = new Set(access.filter(change => !change.after).map(change => change.id));
    const linked = rows.filter(row => row.accessAppId && deletedAccessIds.has(row.accessAppId));
    const confirmation = fingerprint({ id, before, after, apps, dns, access, linked });
    return {
      before, after, hostname, replacement, apps, removesHostname, dns, access, linked,
      preview: {
        confirmation,
        removedRuleCount: ingress.length - nextIngress.length,
        applications: apps.map(({ row, otherHostnames }) => ({
          id: row.id, name: row.name, otherHostnames, canDelete: removesHostname && !otherHostnames.length,
        })),
        accessApplications: access.map(change => ({ id: change.id, name: change.before.name, action: change.after ? 'update' : 'delete' })),
        dnsToRemove: dns.remove?.hostname, dnsToCreate: dns.create?.hostname,
        hostnameRetained: !removesHostname,
      } satisfies TunnelHostnamePreview,
    };
  }

  private async planDns(id: string, hostname: string, replacement?: string): Promise<DnsPlan> {
    const zones = await cloudflareResult('read DNS zones', () => this.cloudflare.getZones(true));
    const zoneFor = (host: string) => zones.filter(zone => {
      const name = zone.name.toLowerCase();
      return host === name || host.endsWith('.' + name);
    }).sort((a, b) => b.name.length - a.name.length)[0];
    const originalZone = zoneFor(hostname);
    let remove: DnsChange | undefined;
    let externalRecord = false;
    const targets = [id.toLowerCase() + '.cfargotunnel.com', id.toLowerCase() + '.fed-cfargotunnel.com'];
    if (originalZone) {
      const records = await this.readDns(originalZone.id, hostname);
      const matches = records.filter(record => record.type === 'CNAME' && targets.includes(dnsTarget(record)));
      if (matches.length > 1) throw new ConflictException('CloudGate could not identify a unique DNS record for the hostname.');
      if (matches[0]) remove = { hostname, zoneId: originalZone.id, record: matches[0] };
      externalRecord = records.some(record => pointsOutsideTunnel(record, remove));
    }
    if (!replacement) return { remove, originalZoneId: originalZone?.id, externalRecord };
    const nextZone = zoneFor(replacement);
    if (!nextZone) throw new BadRequestException('The replacement hostname must belong to a DNS zone in the configured Cloudflare account.');
    if ((await this.readDns(nextZone.id, replacement)).length) {
      throw new ConflictException('The replacement hostname already has a DNS record. Choose a different hostname.');
    }
    return {
      remove, originalZoneId: originalZone?.id,
      create: { hostname: replacement, zoneId: nextZone.id, target: remove?.record.content || targets[0] },
    };
  }

  private async readDns(zoneId: string, hostname: string) {
    const records = await cloudflareResult('read DNS for ' + hostname, () => this.cloudflare.getDnsRecords(zoneId, hostname));
    if (!Array.isArray(records)) throw new BadGatewayException('Cloudflare returned an unreadable DNS record list.');
    return records.filter(record => savedHostname(record.name) === hostname);
  }

  private async verifyAccess(hostname: string, replacement: string, zones: string[], apps: ReturnType<typeof affectedApplications>) {
    const accessApps = (await Promise.all([
      this.cloudflare.getAllAccessApps(), ...zones.map(zone => this.cloudflare.getAllZoneAccessApps(zone)),
    ]).catch((error) => {
      throw new BadGatewayException('CloudGate could not check Access coverage for the replacement hostname.', { cause: error });
    })).flat();
    const protectedBy = new Set<string>();
    const replacementApps = new Set<string>();
    for (const app of accessApps) {
      if (app.type === 'bookmark') continue;
      const scopes = app.destinations?.length ? app.destinations.flatMap(dest =>
        dest.type === 'public' && dest.uri ? [{ uri: dest.uri, bypass: (dest.overrides ?? []).map(rule => rule.path_pattern) }] : [],
      ) : [...(app.self_hosted_domains ?? []), ...(app.domain ? [app.domain] : [])].map(uri => ({ uri, bypass: [] as string[] }));
      const destinations = scopes.flatMap(scope => {
        const url = readAddress(scope.uri);
        return url ? [{ url, bypass: scope.bypass }] : [];
      });
      const old = destinations.filter(scope => possiblyMatches(scope.url.hostname, hostname));
      if (destinations.some(scope => possiblyMatches(scope.url.hostname, replacement))) replacementApps.add(app.id);
      if (!old.length) continue;
      protectedBy.add(app.id);
      const next = destinations.filter(scope => definitelyMatches(scope.url.hostname, replacement));
      if (!old.every(previous => next.some(scope =>
        (scope.url.pathname === previous.url.pathname || scope.url.pathname === '/') &&
        scope.bypass.every(pattern => previous.bypass.includes(pattern)),
      ))) {
        throw new ConflictException('The replacement hostname needs equivalent Cloudflare Access coverage before this rule can move.');
      }
    }
    if (apps.some(({ row }) => row.exposureType === Exposure.PUBLIC_WITH_ACCESS && (!row.accessAppId || !protectedBy.has(row.accessAppId)))) {
      throw new ConflictException('CloudGate could not verify Access protection for a linked application.');
    }
    if (protectedBy.size && [...replacementApps].some(id => !protectedBy.has(id))) {
      throw new ConflictException('The replacement hostname overlaps a different Cloudflare Access application.');
    }
  }

  private async planAccessRemoval(hostname: string, zoneId?: string): Promise<AccessChange[]> {
    const [accountApps, zoneApps] = await Promise.all([
      this.cloudflare.getAllAccessApps(),
      zoneId ? this.cloudflare.getAllZoneAccessApps(zoneId) : Promise.resolve<(CloudflareAccessApplication & { id: string })[]>([]),
    ]).catch((error) => { throw new BadGatewayException('CloudGate could not check which Access applications use this hostname.', { cause: error }); });
    const accountIds = new Set(accountApps.map(app => app.id));
    const candidates = [
      ...accountApps.map(app => ({ app, zone: undefined })),
      ...zoneApps.filter(app => !accountIds.has(app.id)).map(app => ({ app, zone: zoneId })),
    ].sort((a, b) => a.app.id.localeCompare(b.app.id));
    const changes = await Promise.all(candidates.filter(({ app }) => removeAccessHostname(app, hostname) !== undefined)
      .map(async ({ app, zone }) => {
        const before = await cloudflareResult('read affected Access application', () => this.cloudflare.getAccessApp(app.id, zone));
        const after = removeAccessHostname(before, hostname);
        if (before?.id !== app.id || after === undefined) {
          throw new ConflictException('An affected Access app changed while loading the preview. Review the impact again.');
        }
        return { id: app.id, zoneId: zone, before, after };
      }));
    return changes;
  }

  private async execute(id: string, plan: Awaited<ReturnType<TunnelHostnamesService['plan']>>, deleteIds: Set<string>) {
    const { before, after, dns } = plan;
    const undo: Undo[] = [];
    const restoreAccess: Undo[] = [];
    const restoredAccessIds = new Map<string, string>();
    let accessUncertain = false;
    let restoredDnsId: string | undefined;
    try {
      const current = await cloudflareResult('verify tunnel configuration', () => this.cloudflare.getTunnelConfig(id));
      if (fingerprint(current) !== fingerprint(before)) throw new ConflictException('Tunnel ingress changed. Review the impact again.');
      const applied = await cloudflareResult('update tunnel ingress', () => this.cloudflare.updateTunnelConfig(id, after));
      undo.push(async () => {
        const live = await cloudflareResult('verify tunnel ingress before restoring it', () => this.cloudflare.getTunnelConfig(id));
        if (fingerprint(live?.config) !== fingerprint(applied?.config ?? after) || (applied?.version !== undefined && live.version !== applied.version)) {
          throw new Error('Tunnel configuration changed after this update.');
        }
        await cloudflareResult('restore tunnel ingress', () => this.cloudflare.updateTunnelConfig(id, before.config));
      });
      let createdDnsId: string | undefined;
      const create = dns.create;
      if (create) {
        if ((await this.readDns(create.zoneId, create.hostname)).length) throw new ConflictException('DNS changed during this edit. Review the impact again.');
        const created = await cloudflareResult('create replacement DNS', () => this.cloudflare.createDnsRecord(create.zoneId, {
          type: 'CNAME', name: create.hostname, content: create.target, ttl: dns.remove?.record.ttl ?? 1,
          proxied: dns.remove?.record.proxied ?? true, comment: dns.remove?.record.comment, tags: dns.remove?.record.tags, settings: dns.remove?.record.settings,
        }));
        if (!created?.id) throw new BadGatewayException('Cloudflare did not return the replacement DNS record ID. Check the new hostname before retrying.');
        createdDnsId = created.id;
        undo.push(async () => {
          const owned = (await this.readDns(create.zoneId, create.hostname)).find(record => record.id === created.id && dnsTarget(record) === dnsTarget(created));
          if (!owned) throw new Error('Replacement DNS changed after this update.');
          await cloudflareResult('remove replacement DNS', () => this.cloudflare.deleteDnsRecord(create.zoneId, created.id));
        });
      }
      const remove = dns.remove;
      if (plan.access.length && dns.originalZoneId) {
        const records = await this.readDns(dns.originalZoneId, plan.hostname);
        if (records.some(record => pointsOutsideTunnel(record, remove))) {
          throw new ConflictException('DNS now points outside this tunnel. Review the hostname again.');
        }
      }
      if (remove) {
        const records = await this.readDns(remove.zoneId, remove.hostname);
        if (!records.some(record => record.id === remove.record.id && record.type === 'CNAME' && dnsTarget(record) === dnsTarget(remove.record))) {
          throw new ConflictException('Existing DNS changed during this edit. Review the impact again.');
        }
        await cloudflareResult('delete existing tunnel DNS', () => this.cloudflare.deleteDnsRecord(remove.zoneId, remove.record.id));
        undo.push(async () => {
          const { name, type, content, ttl, proxied, comment, tags, settings } = remove.record;
          const restored = await cloudflareResult('restore existing tunnel DNS', () => this.cloudflare.createDnsRecord(remove.zoneId, {
            name, type, content, ttl, proxied, comment, tags, settings,
          }));
          if (!restored?.id) throw new Error('Cloudflare did not return the restored DNS record ID.');
          restoredDnsId = restored.id;
        });
      }
      for (const change of plan.access) {
        const { id, zoneId, before, after } = change;
        const restoreCount = restoreAccess.length;
        try {
          const live = await cloudflareResult('verify the affected Access application', () => this.cloudflare.getAccessApp(id, zoneId));
          if (fingerprint(live) !== fingerprint(before)) {
            throw new ConflictException('An affected Access app changed during deletion. Review the impact again.');
          }
          if (after) {
            const applied = await cloudflareResult('update the affected Access application',
              () => this.cloudflare.updateAccessApp(id, accessWritePayload(after), zoneId));
            restoreAccess.push(async () => {
              const current = await cloudflareResult('verify Access before restoring it', () => this.cloudflare.getAccessApp(id, zoneId));
              if (fingerprint(current) !== fingerprint(applied)) throw new Error('Access changed after this update.');
              const restored = await cloudflareResult('restore the Access application', () => this.cloudflare.updateAccessApp(id, accessWritePayload(before), zoneId));
              if (restored?.id !== id || !hasRestoredAccess(restored, before, plan.hostname)) {
                throw new Error('Cloudflare did not confirm restoration of Access coverage.');
              }
            });
            if (applied?.id !== id || applied.type !== after.type || !sameAccessPolicies(applied, after) ||
                removeAccessHostname(applied, plan.hostname) !== undefined) {
              throw new BadGatewayException('Cloudflare did not confirm removal of the hostname from the Access app.');
            }
          } else {
            await cloudflareResult('delete the affected Access application', () => this.cloudflare.deleteAccessApp(id, zoneId));
            restoreAccess.push(async () => {
              const restored = await cloudflareResult('restore the deleted Access application',
                () => this.cloudflare.createAccessApp(accessWritePayload(before), zoneId));
              if (!restored?.id) throw new Error('Cloudflare did not return the restored Access app ID.');
              restoredAccessIds.set(id, restored.id);
              if (!hasRestoredAccess(restored, before, plan.hostname)) {
                throw new Error('Cloudflare did not confirm restoration of Access coverage.');
              }
            });
          }
        } catch (error) {
          if (restoreAccess.length === restoreCount) {
            const current = await this.cloudflare.getAccessApp(id, zoneId).then(
              response => response.success ? response.result : null, () => null,
            );
            accessUncertain = fingerprint(current) !== fingerprint(before);
          }
          throw error;
        }
      }
      await this.prisma.$transaction(async db => {
        const rows = await db.application.findMany({ orderBy: { id: 'asc' } });
        const currentApps = affectedApplications(rows, plan.hostname);
        if (fingerprint(currentApps) !== fingerprint(plan.apps)) throw new ConflictException('Affected applications changed. Review the impact again.');
        const deletedAccessIds = plan.access.filter(change => !change.after).map(change => change.id);
        const currentLinks = rows.filter(row => row.accessAppId && deletedAccessIds.includes(row.accessAppId));
        if (fingerprint(currentLinks) !== fingerprint(plan.linked)) throw new ConflictException('CloudGate Access links changed. Review the impact again.');
        if (plan.replacement?.hostname && plan.removesHostname) {
          const appIds = new Set(currentApps.map(app => app.row.id));
          if (affectedApplications(rows, plan.replacement.hostname).some(app => !appIds.has(app.row.id))) {
            throw new ConflictException('The replacement hostname was linked to another application during the edit.');
          }
        }
        for (const { row } of currentApps) {
          if (deleteIds.has(row.id)) await db.application.delete({ where: { id: row.id } });
          else await db.application.update({ where: { id: row.id }, data: applicationUpdate(row, plan, createdDnsId) });
        }
        if (currentLinks.length) {
          await db.application.updateMany({ where: { accessAppId: { in: deletedAccessIds } }, data: { accessAppId: null } });
        }
        if (plan.removesHostname) {
          const removedAt = new Date();
          await db.unpublishedTunnelHostname.upsert({
            where: { hostname: plan.hostname }, create: { hostname: plan.hostname, removedAt }, update: { removedAt },
          });
        }
      });
    } catch (error) {
      let incomplete = accessUncertain;
      for (const restore of restoreAccess.reverse()) {
        try { await restore(); } catch (recoveryError) {
          logServerError('TunnelHostnamesService.execute', recoveryError, { stage: 'restore Access' });
          incomplete = true;
        }
      }
      // Restore protection before making the old hostname reachable again.
      if (!incomplete) {
        for (const restore of undo.reverse()) {
          try { await restore(); } catch (recoveryError) {
            logServerError('TunnelHostnamesService.execute', recoveryError, { stage: 'restore routing' });
            incomplete = true;
          }
        }
      }
      const removedId = dns.remove?.record.id;
      if ((removedId && restoredDnsId) || restoredAccessIds.size) {
        try {
          await this.prisma.$transaction(async db => {
            for (const row of new Map([...plan.apps.map(app => app.row), ...plan.linked].map(row => [row.id, row])).values()) {
              const ids = parseStoredList(row.dnsRecordId);
              const dnsRecordId = removedId && restoredDnsId && ids.includes(removedId)
                ? JSON.stringify(ids.map(id => id === removedId ? restoredDnsId : id)) : undefined;
              const accessAppId = row.accessAppId ? restoredAccessIds.get(row.accessAppId) : undefined;
              if (!dnsRecordId && !accessAppId) continue;
              const updated = await db.application.updateMany({
                where: { id: row.id, updatedAt: row.updatedAt },
                data: { dnsRecordId, accessAppId },
              });
              if (!updated.count) incomplete = true;
            }
          });
        } catch (recoveryError) {
          logServerError('TunnelHostnamesService.execute', recoveryError, { stage: 'restore local application links' });
          incomplete = true;
        }
      }
      if (incomplete) throw new BadGatewayException('Some changes could not be safely restored. Check Cloudflare Access, DNS, tunnel ingress, and application links before retrying.', { cause: error });
      if (restoredAccessIds.size) {
        throw new BadGatewayException('The hostname change failed. Cloudflare Access was recreated with a new application ID, and CloudGate links were repaired.', { cause: error });
      }
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException('CloudGate could not save the hostname change. Applied Cloudflare changes were restored.', { cause: error });
    }
  }
}

function affectedApplications(apps: Application[], hostname: string) {
  return apps.flatMap(row => {
    const hosts = [...new Set(parseStoredList(row.publicUrl).map(value => savedHostname(value) || value))];
    return hosts.includes(hostname) ? [{ row, otherHostnames: hosts.filter(host => host !== hostname) }] : [];
  });
}

function applicationUpdate(row: Application, plan: {
  hostname: string; removesHostname: boolean; replacement?: { hostname?: string; service: string };
  after: TunnelConfig; dns: DnsPlan;
}, createdDnsId?: string) {
  const replaced = plan.replacement?.hostname;
  const urls = parseStoredList(row.publicUrl).flatMap(value => {
    if (!plan.removesHostname || savedHostname(value) !== plan.hostname) return [value];
    if (!replaced) return [];
    const url = readAddress(value);
    if (!url) return [replaced];
    url.hostname = replaced;
    return /^https?:\/\//i.test(value) ? [url.href.replace(/\/$/, '')] : [url.href.replace(/^https?:\/\//i, '').replace(/\/$/, '')];
  });
  const remainingHosts = new Set(urls.map(savedHostname));
  const sharedHosts = parseStoredList(row.sharedPublicHostnames).flatMap(host => {
    if (!plan.removesHostname || savedHostname(host) !== plan.hostname) return [host];
    return replaced ? [replaced] : [];
  });
  const removedId = plan.dns.remove?.record.id;
  const dnsIds = parseStoredList(row.dnsRecordId).filter(id => id !== removedId);
  if (createdDnsId) dnsIds.push(createdDnsId);
  const unpublished = plan.removesHostname && !urls.length;
  const relevantRules = plan.after.ingress.filter(rule => rule.hostname && remainingHosts.has(savedHostname(rule.hostname)));
  const origins = new Set(relevantRules.map(rule => rule.service));
  const unaccounted = [...remainingHosts].some(host => !relevantRules.some(rule => savedHostname(rule.hostname) === host));
  let destinationUrl = row.destinationUrl;
  if (row.exposureType !== Exposure.LOCAL && !unpublished) {
    if (!unaccounted && origins.size === 1) destinationUrl = [...origins][0];
    else if (plan.replacement && plan.replacement.service !== row.destinationUrl) destinationUrl = '';
  }
  return {
    publicUrl: plan.removesHostname ? JSON.stringify([...new Set(urls)]) : row.publicUrl,
    sharedPublicHostnames: sharedHosts.length ? JSON.stringify([...new Set(sharedHosts)]) : null,
    dnsRecordId: unpublished ? null : plan.removesHostname ? JSON.stringify([...new Set(dnsIds)]) : row.dnsRecordId,
    destinationType: destinationUrl && destinationUrl !== row.destinationUrl ? 'URI' : row.destinationType,
    destinationUrl,
    exposureType: unpublished ? Exposure.LOCAL : row.exposureType,
    tunnelId: unpublished ? null : row.tunnelId,
  };
}

function publicHostname(value: unknown) {
  if (typeof value !== 'string') throw new BadRequestException('Enter a valid public hostname.');
  const host = value.trim().replace(/\.$/, '').toLowerCase();
  if (host.length > 253 || !host.includes('.') || !host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
    throw new BadRequestException('Enter a public hostname without a protocol, path, port, or wildcard.');
  }
  return host;
}

function readAddress(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value);
    return url.username || url.password ? undefined : url;
  } catch { return undefined; }
}

function savedHostname(value?: string) {
  return readAddress(value)?.hostname.replace(/\.$/, '').toLowerCase();
}

const domainBasedAccessTypes = new Set(['self_hosted', 'bookmark', 'ssh', 'vnc', 'rdp', 'biso']);

// Undefined means no change. Null means this exact hostname was the only destination.
function removeAccessHostname(app: CloudflareAccessApplication | null | undefined, hostname: string) {
  if (!app) return undefined;
  const matches = (uri?: string) => savedHostname(uri) === hostname;
  const domainBased = domainBasedAccessTypes.has(app.type);
  const removesDomain = domainBased && matches(app.domain);
  const legacy = app.self_hosted_domains?.filter(uri => !matches(uri));
  const removedLegacy = domainBased && legacy?.length !== app.self_hosted_domains?.length;
  const destinations = app.destinations?.filter(dest => dest.type !== 'public' || !matches(dest.uri));
  const removedDestination = destinations?.length !== app.destinations?.length;
  if (!removedDestination && !removedLegacy && !removesDomain) return undefined;

  if (app.destinations?.length) {
    if (!destinations?.length) return null;
  } else if (!legacy?.length && (!app.domain || removesDomain)) {
    return null;
  }
  const firstPublic = destinations?.find(dest => dest.type === 'public' && dest.uri);
  const replacementDomain = app.destinations?.length
    ? firstPublic && firstPublic.type === 'public' ? firstPublic.uri : ''
    : legacy?.[0];
  return {
    ...app, destinations, self_hosted_domains: domainBased ? legacy : app.self_hosted_domains,
    domain: removesDomain ? replacementDomain ?? '' : app.domain,
  };
}

function accessWritePayload(app: CloudflareAccessApplication): CloudflareAccessApplication {
  if (app.type === 'bookmark') {
    const { name, type, domain, logo_url, app_launcher_visible } = app;
    return { name, type, domain, logo_url, app_launcher_visible };
  }
  const payload = { ...app };
  for (const key of ['id', 'uid', 'aud', 'created_at', 'updated_at'] as const) delete payload[key];
  return payload;
}

function sameAccessPolicies(first: CloudflareAccessApplication, second: CloudflareAccessApplication) {
  const policyIds = (app: CloudflareAccessApplication) => (app.policies ?? []).map(policy => policy.id).sort();
  return fingerprint(policyIds(first)) === fingerprint(policyIds(second));
}

function hasRestoredAccess(restored: CloudflareAccessApplication, before: CloudflareAccessApplication, hostname: string) {
  return restored.type === before.type && sameAccessPolicies(restored, before) && removeAccessHostname(restored, hostname) !== undefined;
}

function pointsOutsideTunnel(record: CloudflareDNSRecord, remove?: DnsChange) {
  return ['A', 'AAAA', 'CNAME'].includes(record.type) &&
    (!remove || record.id !== remove.record.id || record.type !== remove.record.type || dnsTarget(record) !== dnsTarget(remove.record));
}

function wildcardMatches(pattern: string, hostname: string) {
  return pattern.startsWith('*.') && hostname.endsWith(pattern.slice(1).toLowerCase());
}

function possiblyMatches(pattern: string, hostname: string) {
  const expression = pattern.replace(/\.$/, '').split('*').map(part => part.replace(/[^a-z0-9-]/gi, '\\$&')).join('.*');
  return new RegExp('^' + expression + '$', 'i').test(hostname);
}

function definitelyMatches(pattern: string, hostname: string) {
  if (!pattern.includes('*')) return possiblyMatches(pattern, hostname);
  // Treat only a single leftmost wildcard at the same domain depth as verified coverage.
  return pattern.startsWith('*.') && pattern.indexOf('*', 1) === -1 &&
    hostname.split('.').length === pattern.replace(/\.$/, '').split('.').length && possiblyMatches(pattern, hostname);
}

function dnsTarget(record: CloudflareDNSRecord) {
  return record.content?.trim().toLowerCase().replace(/\.$/, '') || '';
}

function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item) ?? '').digest('hex');
}

async function cloudflareResult<T>(action: string, request: () => Promise<CloudflareResponse<T>>): Promise<T> {
  try {
    const { success, result } = await request();
    if (!success) throw new Error('Cloudflare reported failure');
    return result;
  } catch (error) { throw new BadGatewayException('CloudGate could not ' + action + '. Check Cloudflare and try again.', { cause: error }); }
}
