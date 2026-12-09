import { BadGatewayException, BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import type { Application } from '@prisma/client';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication, CloudflareDNSRecord, CloudflareHostnameRoute, CloudflareNetworkRoute, CloudflareResponse, CloudflareZone } from '../cloudflare/cloudflare.types';
import { PrismaService } from '../prisma.service';
import type { ApplicationCleanupItem, ApplicationDeletionPreview, ConfirmApplicationDeletion } from '../shared/types';
import { ApplicationEditService } from './application-edit.service';
import { parseStoredList } from './application-fields';
import { readManagedResources } from './application-resources';
import { readApplicationPolicySettings } from './application-policy-set';

type Action = { item: ApplicationCleanupItem; included?: ApplicationCleanupItem[]; snapshot: unknown; run: () => Promise<unknown> };
type Journal = { completed: ApplicationCleanupItem[]; publicationHosts: string[] };

@Injectable()
export class ApplicationDeleteService {
  constructor(private readonly db: PrismaService, private readonly cf: CloudflareService, private readonly edit: ApplicationEditService) {}

  async preview(id: string, dedicated = false): Promise<ApplicationDeletionPreview> {
    return (await this.plan(id, dedicated)).preview;
  }

  async delete(id: string, input: ConfirmApplicationDeletion) {
    if (!input || typeof input.confirmation !== 'string' || (input.deleteDedicatedTunnel !== undefined && typeof input.deleteDedicatedTunnel !== 'boolean')) {
      throw new BadRequestException('Review the application cleanup before deleting it.');
    }
    return this.edit.withApplicationChange(async () => {
      const { app, actions, preview, publicationHosts } = await this.plan(id, input.deleteDedicatedTunnel === true);
      if (preview.confirmation !== input.confirmation) {
        throw new ConflictException('Application cleanup changed. Review the latest preview before deleting.');
      }
      const journal: Journal = { completed: preview.completed, publicationHosts };
      const started = await this.db.application.updateMany({
        where: { id, updatedAt: app.updatedAt }, data: { deletionProgress: JSON.stringify(journal) },
      });
      if (!started.count) throw new ConflictException('The application changed. Review cleanup again.');
      for (const action of actions) {
        try {
          await action.run();
          journal.completed.push(action.item, ...action.included ?? []);
          await this.db.application.update({ where: { id }, data: { deletionProgress: JSON.stringify(journal) } });
        } catch (error) {
          const detail = error instanceof HttpException ? error.message : 'CloudGate could not record the cleanup progress.';
          throw new BadGatewayException('Cleanup paused at ' + action.item.name + '. ' + detail + ' Review the updated preview to continue.', { cause: error });
        }
      }
      try {
        await this.db.$transaction(async db => {
          for (const hostname of publicationHosts) {
            const removedAt = new Date();
            await db.unpublishedTunnelHostname.upsert({ where: { hostname }, create: { hostname, removedAt }, update: { removedAt } });
          }
          await db.application.delete({ where: { id } });
        });
      } catch (error) {
        throw new BadGatewayException('Cloudflare cleanup finished. CloudGate could not remove the local record. Review the preview to continue.', { cause: error });
      }
      return { id };
    });
  }

  private async plan(id: string, dedicated: boolean) {
    const rows = await this.db.application.findMany({ orderBy: { id: 'asc' } });
    const app = rows.find(row => row.id === id);
    if (!app) throw new NotFoundException('Application not found.');
    const otherApps = rows.filter(row => row.id !== id);
    const journal: Journal = app.deletionProgress ? JSON.parse(app.deletionProgress) : { completed: [], publicationHosts: [] };
    const actions: Action[] = [];
    const keep: ApplicationCleanupItem[] = [];
    const managed = readManagedResources(app.managedResources);
    const tunnels = parseStoredList(app.tunnelId);
    const tunnel = tunnels.length === 1 ? tunnels[0] : undefined;
    const hosts = publicHosts(app);
    const safeHosts = new Set<string>();
    const publicationHosts = new Set<string>();
    const zones = hosts.length && tunnel ? await cfResult('read DNS zones', () => this.cf.getZones(true)) : [];
    const ingress = hosts.length && tunnel ? await optionalResource('read tunnel ingress', () => this.cf.getTunnelConfig(tunnel)) : null;
    const otherHosts = new Set(otherApps.flatMap(publicHosts));
    const otherDns = new Set(otherApps.flatMap(row => parseStoredList(row.dnsRecordId)));
    const dnsIds = new Set(parseStoredList(app.dnsRecordId));
    const borrowed = new Set(parseStoredList(app.sharedPublicHostnames).map(hostname));

    for (const host of hosts) {
      const zone = zoneFor(host, zones);
      if (!zone || !tunnel || otherHosts.has(host) || borrowed.has(host)) {
        keep.push(item('ingress', host, host, 'Shared hostname or unverified tunnel ownership'));
        continue;
      }
      const records = await this.addresses(zone.id, host);
      const record = records.length === 1 ? records[0] : undefined;
      const canRemoveDns = record && record.type === 'CNAME' && dnsIds.has(record.id) && !otherDns.has(record.id) &&
        pointsToTunnel(record, tunnel) && record.comment === 'CloudGate application ' + id;
      const rules = ingress?.config.ingress.filter(rule => hostname(rule.hostname) === host) ?? [];
      const ownedRule = ingress?.source !== 'local' && ingress?.config.ingress.length &&
        !ingress.config.ingress.at(-1)?.hostname && canRemoveDns && rules.length === 1 &&
        !rules[0].path && rules[0].service === app.destinationUrl;
      if (ownedRule) {
        const expected = fingerprint(rules[0]);
        actions.push({ item: item('ingress', host, host), snapshot: expected, run: async () => {
          const live = await cfResult('verify the current ingress configuration', () => this.cf.getTunnelConfig(tunnel));
          const matches = live.config.ingress.filter(rule => hostname(rule.hostname) === host);
          const liveDns = await this.addresses(zone.id, host);
          if (live.source === 'local' || matches.length !== 1 || fingerprint(matches[0]) !== expected ||
              liveDns.length !== 1 || fingerprint(liveDns[0]) !== fingerprint(record)) {
            throw new ConflictException('Ingress or DNS ownership changed.');
          }
          await cfResult('remove application ingress', () => this.cf.updateTunnelConfig(tunnel, {
            ...live.config, ingress: live.config.ingress.filter(rule => rule !== matches[0]),
          }));
        } });
      } else if (rules.length) keep.push(item('ingress', host, host, 'Ingress is externally managed or has additional rules'));

      if (canRemoveDns && (ownedRule || !rules.length)) {
        const expected = fingerprint(record);
        actions.push({ item: item('dns', record.id, host), snapshot: expected, run: async () => {
          const live = await this.addresses(zone.id, host);
          if (!live.length) return;
          if (live.length !== 1 || fingerprint(live[0]) !== expected) throw new ConflictException('DNS ownership changed.');
          const liveIngress = await optionalResource('verify DNS cleanup scope', () => this.cf.getTunnelConfig(tunnel));
          if (liveIngress?.config.ingress.some(rule => hostname(rule.hostname) === host)) {
            throw new ConflictException('The hostname still has ingress on the selected tunnel.');
          }
          await cfResult('delete the application DNS record', () => this.cf.deleteDnsRecord(zone.id, record.id));
        } });
      } else if (records.length) keep.push(item('dns', record?.id ?? host, host, 'DNS is shared, externally managed, or its ownership could not be verified'));
      if ((!records.length || canRemoveDns) && (!rules.length || ownedRule)) {
        if (!hasFallbackIngress(ingress?.config.ingress ?? [], host) && !await this.hasWildcardDns(zone, host)) safeHosts.add(host);
        if (canRemoveDns || journal.publicationHosts.includes(host)) publicationHosts.add(host);
      }
    }

    const needPrivate = app.exposureType === 'WARP' || managed.some(resource => resource.kind !== 'access');
    const privateRoutes = needPrivate ? await this.privateRoutes() : { ip: [], hostname: [] };
    const privateIds = new Set<string>();
    for (const resource of managed) {
      if (resource.kind === 'access') continue;
      const collection = privateRoutes[resource.kind];
      const live = collection.find(route => route.id === resource.id);
      if (!live) continue;
      const kind = resource.kind === 'ip' ? 'private-ip' : 'private-hostname';
      const shared = otherApps.some(row => routeUses(resource, row));
      if (shared || routeTarget(live) !== resource.target || live.tunnel_id !== resource.tunnelId) {
        keep.push(item(kind, resource.id, resource.target, 'Private route is shared or changed in Cloudflare'));
        continue;
      }
      privateIds.add(resource.id);
      actions.push({ item: item(kind, resource.id, resource.target), snapshot: fingerprint(live), run: async () => {
        const current = (await this.privateRoutes())[resource.kind].find(route => route.id === resource.id);
        if (!current) return;
        if (fingerprint(current) !== fingerprint(live)) throw new ConflictException('The private route changed.');
        await cfResult<unknown>('delete the private route', () => resource.kind === 'ip'
          ? this.cf.deletePrivateNetwork(resource.id) : this.cf.deletePrivateHostnameRoute(resource.id));
      } });
    }
    if (app.exposureType === 'WARP') {
      const target = originHost(app.destinationUrl);
      for (const route of privateRoutes.ip) {
        if (!managed.some(resource => resource.id === route.id) && inNetwork(target, route.network)) {
          keep.push(item('private-ip', route.id, route.network ?? target, 'Reused or externally managed private route'));
        }
      }
      for (const route of privateRoutes.hostname) {
        if (!managed.some(resource => resource.id === route.id) && hostnameRouteMatches(route, target)) {
          keep.push(item('private-hostname', route.id, route.hostname ?? target, 'Reused or externally managed hostname route'));
        }
      }
    }

    const managedAccess = new Set(managed.filter(resource => resource.kind === 'access').map(resource => resource.id));
    if (app.accessAppId && !managedAccess.has(app.accessAppId)) {
      keep.push(item('access', app.accessAppId, 'Linked Access app', 'Linked or imported Access app'));
    }
    const accessAffectedHosts = (access: CloudflareAccessApplication) => access.destinations?.length
      ? access.destinations.flatMap(dest => dest.type === 'public' ? [hostname(dest.uri)] : [])
      : [...(access.self_hosted_domains ?? []), ...(access.domain ? [access.domain] : [])].map(hostname);
    for (const accessId of managedAccess) {
      if (otherApps.some(row => row.accessAppId === accessId)) {
        keep.push(item('access', accessId, 'Linked Access app', 'Another application links to this Access app'));
        continue;
      }
      const access = await optionalResource('read the Access application', () => this.cf.getAccessApp(accessId));
      if (!access) continue;
      const liveRoutes = !needPrivate && access.destinations?.some(dest => dest.type === 'private') ? await this.privateRoutes() : privateRoutes;
      const remainingPrivate = {
        ip: liveRoutes.ip.filter(route => !privateIds.has(route.id)),
        hostname: liveRoutes.hostname.filter(route => !privateIds.has(route.id)),
      };
      const managedPrivate = managed.filter(resource => resource.kind !== 'access');
      const privateScope = (target: string) => originHost(app.destinationUrl) === target || managedPrivate.some(resource =>
        resource.kind === 'hostname' ? resource.target === target : inNetwork(target, resource.target));
      if (access.id !== accessId || !accessCanBeRemoved(access, safeHosts, remainingPrivate, privateScope)) {
        keep.push(item('access', accessId, access.name, 'Access still covers a shared or reachable destination'));
        continue;
      }
      const policySettings = access.policies?.length ? await readApplicationPolicySettings(this.cf, accessId) : undefined;
      for (const policy of policySettings?.policies ?? []) {
        if (policySettings?.mode === 'reusable') keep.push(item('policy', policy.id, policy.name, 'Reusable Access policy'));
      }
      const included = policySettings?.mode === 'inline'
        ? policySettings.policies.map(policy => item('policy', policy.id, policy.name)) : [];
      actions.push({ item: item('access', accessId, access.name), included, snapshot: [fingerprint(access), policySettings?.revision], run: async () => {
        const live = await optionalResource('verify the Access application', () => this.cf.getAccessApp(accessId));
        if (!live) return;
        if (fingerprint(live) !== fingerprint(access)) throw new ConflictException('The Access application changed.');
        if (policySettings && (await readApplicationPolicySettings(this.cf, accessId)).revision !== policySettings.revision) {
          throw new ConflictException('The Access policies changed.');
        }
        for (const host of accessAffectedHosts(live)) {
          const zone = zoneFor(host, zones);
          if (!zone || (await this.addresses(zone.id, host)).length || await this.hasWildcardDns(zone, host)) {
            throw new ConflictException('A public Access destination is still reachable.');
          }
        }
        if (tunnel && accessAffectedHosts(live).length) {
          const liveIngress = await optionalResource('verify public routing before removing Access', () => this.cf.getTunnelConfig(tunnel));
          if (liveIngress && accessAffectedHosts(live).some(host =>
            liveIngress.config.ingress.some(rule => hostname(rule.hostname) === host) || hasFallbackIngress(liveIngress.config.ingress, host))) {
            throw new ConflictException('A public Access destination still has ingress.');
          }
        }
        const routes = live.destinations?.some(dest => dest.type === 'private') ? await this.privateRoutes() : { ip: [], hostname: [] };
        if (!accessCanBeRemoved(live, safeHosts, routes, privateScope)) throw new ConflictException('A private Access destination is still reachable.');
        await cfResult('delete the Access application and its app-only policies', () => this.cf.deleteAccessApp(accessId));
      } });
    }

    for (const tunnelId of tunnels) {
      if (!dedicated || tunnelId !== tunnel || otherApps.some(row => parseStoredList(row.tunnelId).includes(tunnelId))) {
        keep.push(item('tunnel', tunnelId, tunnelId, 'Shared tunnel or excluded from cleanup'));
        continue;
      }
      const pendingDns = new Set(actions.filter(action => action.item.kind === 'dns').map(action => action.item.id));
      const pendingIngress = new Set(actions.filter(action => action.item.kind === 'ingress').map(action => action.item.id));
      const status = await this.dedicatedTunnel(tunnelId, pendingDns, pendingIngress, privateIds);
      if (!status) continue;
      if (status.reason) {
        keep.push(item('tunnel', tunnelId, status.name, status.reason));
        continue;
      }
      actions.push({ item: item('tunnel', tunnelId, status.name), snapshot: status, run: async () => {
        const latest = await this.dedicatedTunnel(tunnelId);
        if (!latest) return;
        if (latest.reason) throw new ConflictException(latest.reason);
        await cfResult('delete the dedicated tunnel', () => this.cf.deleteTunnel(tunnelId));
      } });
    }

    return { app, actions, publicationHosts: [...publicationHosts], preview: {
      confirmation: fingerprint([app.id, app.updatedAt, journal, dedicated, keep, actions.map(action => [action.item, action.snapshot])]),
      remove: actions.flatMap(action => [action.item, ...action.included ?? []]), keep, completed: journal.completed,
    } satisfies ApplicationDeletionPreview };
  }

  private async privateRoutes() {
    try {
      const [ip, hostnames] = await Promise.all([this.cf.getAllPrivateNetworks(), this.cf.getAllPrivateHostnameRoutes()]);
      return { ip: ip.filter(route => !route.deleted_at), hostname: hostnames.filter(route => !route.deleted_at) };
    } catch (error) { throw new BadGatewayException('CloudGate could not verify Cloudflare private routes.', { cause: error }); }
  }

  private async addresses(zone: string, host: string) {
    const records = await cfResult('read DNS for ' + host, () => this.cf.getDnsRecords(zone, host));
    return records.filter(record => hostname(record.name) === host && ['A', 'AAAA', 'CNAME'].includes(record.type));
  }

  private async hasWildcardDns(zone: CloudflareZone, host: string) {
    const labels = host.split('.');
    for (let offset = 1; offset < labels.length; offset++) {
      const suffix = labels.slice(offset).join('.');
      if (suffix !== zone.name && !suffix.endsWith('.' + zone.name)) break;
      if ((await this.addresses(zone.id, '*.' + suffix)).length) return true;
    }
    return false;
  }

  private async dedicatedTunnel(id: string, dns = new Set<string>(), ingress = new Set<string>(), privateIds = new Set<string>()) {
    const tunnel = await optionalResource('read the dedicated tunnel', () => this.cf.getTunnel(id));
    if (!tunnel || tunnel.deleted_at) return null;
    const name = tunnel.name || id;
    const connections = await cfResult('verify tunnel connections', () => this.cf.getTunnelConnections(id));
    const verifiedInactive = tunnel.status === 'inactive' || tunnel.status === 'down';
    if (tunnel.id !== id || connections.length || !verifiedInactive) {
      return { name, reason: 'Tunnel still has active or unverified connectors' };
    }
    const routes = await this.privateRoutes();
    if ([...routes.ip, ...routes.hostname].some(route => route.tunnel_id === id && !privateIds.has(route.id))) {
      return { name, reason: 'Tunnel serves other private routes' };
    }
    const config = await cfResult('verify dedicated tunnel ingress', () => this.cf.getTunnelConfig(id));
    if (config.source === 'local' || config.config.ingress.some(rule => rule.hostname
      ? !ingress.has(hostname(rule.hostname)) : !/^http_status:\d{3}$/.test(rule.service))) {
      return { name, reason: 'Tunnel has other ingress or is managed locally' };
    }
    const zones = await cfResult('read account DNS zones', () => this.cf.getZones(true));
    for (const zone of zones) {
      const records = await this.cf.getAllDnsRecords(zone.id).catch((error) => {
        throw new BadGatewayException('CloudGate could not verify all DNS references to the tunnel.', { cause: error });
      });
      if (records.some(record => record.type === 'CNAME' && pointsToTunnel(record, id) && !dns.has(record.id))) {
        return { name, reason: 'Tunnel has other DNS references' };
      }
    }
    return { name };
  }
}

function item(kind: ApplicationCleanupItem['kind'], id: string, name: string, reason?: string): ApplicationCleanupItem {
  return { kind, id, name, ...(reason && { reason }) };
}

function hostname(raw?: string) {
  if (!raw) return '';
  try {
    return new URL(raw.includes('://') ? raw : 'https://' + raw).hostname.toLowerCase().replace(/\.$/, '');
  } catch { return ''; }
}

function publicHosts(app: Application) {
  return [...new Set(parseStoredList(app.publicUrl).map(hostname).filter(host => /^[a-z\d.-]+$/i.test(host) && host.includes('.')))];
}

function zoneFor(host: string, zones: CloudflareZone[]) {
  return zones.filter(zone => host === zone.name || host.endsWith('.' + zone.name)).sort((a, b) => b.name.length - a.name.length)[0];
}

function pointsToTunnel(record: CloudflareDNSRecord, id: string) {
  return [id + '.cfargotunnel.com', id + '.fed-cfargotunnel.com'].includes(hostname(record.content));
}

function hasFallbackIngress(rules: { hostname?: string; service: string }[], host: string) {
  return rules.some(rule => rule.hostname
    ? rule.hostname.startsWith('*.') && host.endsWith(hostname(rule.hostname).slice(1))
    : !/^http_status:\d{3}$/.test(rule.service));
}

function routeTarget(route: CloudflareNetworkRoute | CloudflareHostnameRoute) {
  return 'network' in route ? route.network : 'hostname' in route ? hostname(route.hostname) : undefined;
}

function originHost(origin: string) {
  const literal = origin.replace(/^\[|\]$/g, '');
  if (isIP(literal)) return literal;
  const legacyIpv6 = /^([\da-f:.]*:[\da-f:.]*:[\da-f:.]*):(\d+)$/i.exec(origin);
  if (legacyIpv6 && isIP(legacyIpv6[1])) return legacyIpv6[1];
  return hostname(origin).replace(/^\[|\]$/g, '');
}

function routeUses(resource: { kind: 'ip' | 'hostname'; target: string }, row: Application) {
  const host = originHost(row.destinationUrl);
  return resource.kind === 'hostname' ? host === resource.target : inNetwork(host, resource.target);
}

function hostnameRouteMatches(route: CloudflareHostnameRoute, target: string) {
  const scope = hostname(route.hostname);
  return scope === target || (scope.startsWith('*.') && target.endsWith(scope.slice(1)));
}

function inNetwork(ip: string, network?: string) {
  if (!network) return false;
  const [address, rawPrefix] = network.split('/');
  const family = isIP(ip);
  if (!family || family !== isIP(address) || !/^\d+$/.test(rawPrefix ?? '')) return false;
  const options = family === 4 ? 'ipv4' : 'ipv6';
  const block = new BlockList();
  try { block.addSubnet(address, Number(rawPrefix), options); return block.check(ip, options); } catch { return false; }
}

function accessCanBeRemoved(app: CloudflareAccessApplication, safeHosts: Set<string>, routes: { ip: CloudflareNetworkRoute[]; hostname: CloudflareHostnameRoute[] },
  privateScope: (target: string) => boolean) {
  if (!['bookmark', 'self_hosted'].includes(app.type)) return false;
  if (!app.destinations?.length) {
    const names = [...(app.self_hosted_domains ?? []), ...(app.domain ? [app.domain] : [])];
    return names.length > 0 && names.every(address => safeHosts.has(hostname(address)));
  }
  return app.destinations.every(dest => {
    if (dest.type === 'public') return safeHosts.has(hostname(dest.uri));
    if (dest.type !== 'private') return false;
    if (dest.hostname) {
      const host = hostname(dest.hostname);
      return !!host && !host.includes('*') && privateScope(host) && !routes.hostname.some(route => hostnameRouteMatches(route, host));
    }
    const [ip, prefix] = dest.cidr?.split('/') ?? [];
    return !!ip && (prefix === '128' && isIP(ip) === 6 || prefix === '32' && isIP(ip) === 4) &&
      privateScope(ip) && !routes.ip.some(route => inNetwork(ip, route.network));
  });
}

function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value, (_key, entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b))) : entry) ?? '').digest('hex');
}

async function cfResult<T>(action: string, request: () => Promise<CloudflareResponse<T>>) {
  try {
    const response = await request();
    if (!response.success) throw new Error('Cloudflare rejected the request');
    return response.result;
  } catch (error) { throw new BadGatewayException('CloudGate could not ' + action + '.', { cause: error }); }
}

async function optionalResource<T>(action: string, request: () => Promise<CloudflareResponse<T>>) {
  return cfResult(action, async () => {
    try { return await request(); } catch (error) {
      if (error instanceof CloudflareRequestError && error.status === 404) {
        return { success: true, result: null, errors: [], messages: [] };
      }
      throw error;
    }
  });
}
