import { BadGatewayException, BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { BlockList, isIP } from 'node:net';
import type { Application as StoredApplication } from '@prisma/client';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication, CloudflareDNSRecord, CloudflareIngressRule, CloudflareResponse, CloudflareTunnelConfig } from '../cloudflare/cloudflare.types';
import { PrismaService } from '../prisma.service';
import { normalizeServerLogoUrl } from '../shared/server-branding';
import { ApplicationExposureTypeEnum as Exposure, type UpdateApplicationData } from '../shared/types';
import { getPrivateAccessDestination, parseStoredList, validateLocalDestination } from './application-fields';

type TunnelConfig = CloudflareTunnelConfig['config'];
type Undo = () => Promise<unknown>;
type AccessPlan = { id?: string | null; previous?: CloudflareAccessApplication; payload?: CloudflareAccessApplication };
type HostPlan = { hostname: string; zoneId: string; record?: CloudflareDNSRecord };

@Injectable()
export class ApplicationEditService {
  private editing = false;

  constructor(private readonly db: PrismaService, private readonly cloudflare: CloudflareService) {}

  async update(id: string, input: UpdateApplicationData) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Enter valid application settings.');
    if (this.editing) throw new ConflictException('Another application edit is in progress. Try again shortly.');
    this.editing = true;
    try {
      return await this.edit(id, input);
    } finally {
      this.editing = false;
    }
  }

  private async edit(id: string, input: UpdateApplicationData) {
    const current = await this.db.application.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Application not found.');
    const where = { id, updatedAt: current.updatedAt };
    if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== current.updatedAt.toISOString()) {
      throw new ConflictException('This application changed. Reload its settings before saving.');
    }

    const state = editFields(current, input);
    const routing = state.publicRoutingChanged ? await this.planPublicRouting(current, state) : undefined;
    if (state.exposureType === Exposure.WARP && (state.exposureChanged || state.originChanged || state.tunnelChanged)) {
      await this.checkPrivateRoute(state.destinationUrl, state.tunnelId);
    }
    const access = await this.planAccess(current, input, state);

    const undo: Undo[] = [];
    const restoredDns = new Map<string, string>();
    try {
      // Retire old routes before moving Access coverage. Install new routes only after Access is ready.
      if (routing) await this.applyIngress(routing, undo, 'retire');
      const accessAppId = await this.applyAccess(access, undo);
      if (routing) await this.applyIngress(routing, undo, 'publish');
      const dnsRecordId = routing ? await this.applyDns(routing, current, undo, restoredDns) : current.dnsRecordId;
      const saved = await this.db.application.updateMany({ where, data: {
        name: state.name, logoUrl: state.logoUrl, destinationType: state.destinationType, destinationUrl: state.destinationUrl,
        nameManagedLocally: current.nameManagedLocally || state.name !== current.name,
        logoManagedLocally: current.logoManagedLocally || input.logoUrl !== undefined,
        exposureType: state.exposureType, accessAppId, dnsRecordId,
        tunnelId: state.tunnelChanged || state.exposureChanged ? state.tunnelId || null : current.tunnelId,
        publicUrl: state.publicRoutingChanged ? JSON.stringify(state.hosts) : current.publicUrl,
      } });
      if (!saved.count) throw new ConflictException('This application changed while saving. Reload and try again.');
    } catch (error) {
      let incomplete = false;
      for (const restore of undo.reverse()) {
        try { await restore(); } catch { incomplete = true; }
      }
      if (restoredDns.size) {
        try {
          const refs = parseStoredList(current.dnsRecordId).map(recordId => restoredDns.get(recordId) ?? recordId);
          const saved = await this.db.application.updateMany({ where, data: { dnsRecordId: JSON.stringify(refs) } });
          if (!saved.count) incomplete = true;
        } catch { incomplete = true; }
      }
      if (incomplete) throw new BadGatewayException('The edit failed and some Cloudflare changes could not be restored. Check DNS, tunnel ingress, and Access in Cloudflare before retrying.');
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException('CloudGate could not save the application. Applied Cloudflare changes were rolled back.');
    }
    return this.db.application.findUniqueOrThrow({ where: { id } });
  }

  private async planPublicRouting(current: StoredApplication, state: EditFields) {
    const previousHosts = state.previousHosts.map(hostname);
    const oldTunnels = parseStoredList(current.tunnelId);
    if (previousHosts.length && oldTunnels.length !== 1) {
      throw new ConflictException('The existing app needs a single confirmed tunnel mapping before its public routes can be edited.');
    }
    const oldTunnel = previousHosts.length ? oldTunnels[0] : undefined;
    const newTunnel = state.hosts.length ? state.tunnelId : undefined;
    if (state.hosts.length && !newTunnel) throw new BadRequestException('Select a tunnel for the public hostnames.');
    const old = new Map<string, HostPlan>();
    const next = new Map<string, HostPlan>();
    const savedIds = new Set(parseStoredList(current.dnsRecordId));
    const zones = await call('read Cloudflare DNS zones', () => this.cloudflare.getZones(true));
    const otherApps = await this.db.application.findMany({ where: { id: { not: current.id } }, select: { publicUrl: true, dnsRecordId: true } });
    const otherHosts = new Set(otherApps.flatMap(app => parseStoredList(app.publicUrl).map(storedHostname)));
    const otherIds = new Set(otherApps.flatMap(app => parseStoredList(app.dnsRecordId)));

    for (const host of new Set([...previousHosts, ...state.hosts])) {
      if (otherHosts.has(host)) throw new ConflictException(`${host} is registered to another CloudGate application.`);
      const zone = zones.filter(zone => host === zone.name.toLowerCase() || host.endsWith(`.${zone.name.toLowerCase()}`))
        .sort((a, b) => b.name.length - a.name.length)[0];
      if (!zone) throw new ConflictException(`Cloudflare has no managed DNS zone for ${host}.`);
      const template = { hostname: host, zoneId: zone.id };
      const dns = await call(`read DNS for ${host}`, () => this.cloudflare.getDnsRecords(zone.id, host));
      const records = dns.filter(record => storedHostname(record.name) === host);
      if (previousHosts.includes(host)) {
        const [record] = records;
        if (records.length !== 1 || record.type !== 'CNAME' || !savedIds.has(record.id) || otherIds.has(record.id) ||
            record.content?.replace(/\.$/, '').toLowerCase() !== `${oldTunnel}.cfargotunnel.com`.toLowerCase()) {
          throw new ConflictException(`CloudGate cannot confirm ownership of DNS for ${host}. Reconcile this hostname in Cloudflare before editing it.`);
        }
        old.set(host, { ...template, record });
      } else if (records.length) {
        throw new ConflictException(`${host} already has a DNS record. Choose a different hostname.`);
      }
      if (state.hosts.includes(host)) next.set(host, old.get(host) ?? template);
    }

    const tunnels = new Map<string, { before: CloudflareTunnelConfig; after: TunnelConfig }>();
    const movingRules = new Map<string, CloudflareIngressRule>();
    for (const tunnelId of new Set([oldTunnel, newTunnel])) {
      if (!tunnelId) continue;
      const before = await call('read the tunnel ingress', () => this.cloudflare.getTunnelConfig(tunnelId));
      if (!Array.isArray(before.config?.ingress)) throw new ConflictException('The tunnel has no readable managed ingress configuration.');
      const existing = before.config.ingress;
      if (tunnelId === oldTunnel) {
        for (const host of previousHosts) {
          const matches = existing.filter(rule => rule.hostname?.toLowerCase() === host);
          if (matches.length !== 1 || matches[0].path || matches[0].service !== current.destinationUrl) {
            throw new ConflictException(`Tunnel ingress for ${host} changed or contains path rules. Reconcile it before editing.`);
          }
          movingRules.set(host, matches[0]);
        }
      }
      const ingress = existing.flatMap(rule => {
        const host = rule.hostname?.toLowerCase();
        if (tunnelId !== oldTunnel || !host || !old.has(host)) return [rule];
        return tunnelId === newTunnel && next.has(host) ? [{ ...rule, service: state.destinationUrl }] : [];
      });
      if (tunnelId === newTunnel) {
        for (const host of state.hosts) {
          if (tunnelId === oldTunnel && old.has(host)) continue;
          if (ingress.some(rule => rule.hostname?.toLowerCase() === host)) throw new ConflictException(`The selected tunnel already has ingress for ${host}.`);
          // Place new hostnames before any wildcard that would intercept them and before the catch-all.
          const original = movingRules.get(host);
          const rule = { ...original, hostname: host, service: state.destinationUrl };
          const nextMatch = ingress.findIndex(rule => !rule.hostname || (rule.hostname.startsWith('*.') && host.endsWith(rule.hostname.slice(1).toLowerCase())));
          ingress.splice(nextMatch < 0 ? ingress.length : nextMatch, 0, rule);
        }
      }
      if (!ingress.length || ingress[ingress.length - 1].hostname) ingress.push({ service: 'http_status:404' });
      tunnels.set(tunnelId, { before, after: { ...before.config, ingress } });
    }
    return { old, next, oldTunnel, newTunnel, tunnels };
  }

  private async applyIngress(plan: Awaited<ReturnType<ApplicationEditService['planPublicRouting']>>, undo: Undo[], phase: 'retire' | 'publish') {
    for (const [id, tunnel] of plan.tunnels) {
      const { before } = tunnel;
      if (phase === 'retire' && id !== plan.oldTunnel) continue;
      const after = phase === 'publish' ? tunnel.after : {
        ...before.config,
        ingress: before.config.ingress.filter(rule => {
          const host = rule.hostname?.toLowerCase();
          return !host || !plan.old.has(host) || (id === plan.newTunnel && plan.next.has(host));
        }),
      };
      if (same(before.config, after)) continue;
      const current = await call('verify the current tunnel configuration', () => this.cloudflare.getTunnelConfig(id));
      if (before.version !== current.version || !same(before.config, current.config)) {
        throw new ConflictException('Tunnel ingress changed during this edit. Reload and retry.');
      }
      const applied = await call('update tunnel ingress', () => this.cloudflare.updateTunnelConfig(id, after));
      tunnel.before = { ...applied, config: applied.config ?? after };
      undo.push(async () => {
        const live = await call('verify tunnel ingress before restoring it', () => this.cloudflare.getTunnelConfig(id));
        if (live.version !== tunnel.before.version || !same(live.config, tunnel.before.config)) throw new Error('Tunnel changed after the update');
        if (!same(live.config, applied.config ?? after)) throw new Error('An ingress update could not be restored');
        const restored = await call('restore tunnel ingress', () => this.cloudflare.updateTunnelConfig(id, before.config));
        tunnel.before = { ...restored, config: restored.config ?? before.config };
      });
    }
  }

  private async applyDns(plan: Awaited<ReturnType<ApplicationEditService['planPublicRouting']>>, current: StoredApplication, undo: Undo[], restored: Map<string, string>) {
    const ids: string[] = [];
    for (const host of plan.next.values()) {
      const { hostname, zoneId, record } = host;
      const content = `${plan.newTunnel}.cfargotunnel.com`;
      if (record) {
        if (plan.newTunnel !== plan.oldTunnel) {
          await this.verifyDns(host);
          await call(`update DNS for ${hostname}`, () => this.cloudflare.updateDnsRecord(zoneId, record.id, { content }));
          undo.push(async () => {
            await this.verifyDns({ ...host, record: { ...record, content } });
            await call(`restore DNS for ${hostname}`, () => this.cloudflare.updateDnsRecord(zoneId, record.id, { content: record.content }));
          });
        }
        ids.push(record.id);
      } else {
        await this.verifyDns(host);
        const created = await call(`create DNS for ${hostname}`, () => this.cloudflare.createDnsRecord(zoneId, {
          name: hostname, content, type: 'CNAME', ttl: 1, proxied: true, comment: `CloudGate application ${current.id}`,
        }));
        if (!created.id) throw new BadGatewayException(`Cloudflare did not return a DNS ID for ${hostname}. Check the record in Cloudflare before retrying.`);
        undo.push(async () => {
          await this.verifyDns({ ...host, record: created });
          await call(`remove new DNS for ${hostname}`, () => this.cloudflare.deleteDnsRecord(zoneId, created.id));
        });
        ids.push(created.id);
      }
    }
    for (const host of plan.old.values()) {
      const { hostname, record, zoneId } = host;
      if (plan.next.has(hostname) || !record) continue;
      await this.verifyDns(host);
      await call(`remove the previous DNS record for ${hostname}`, () => this.cloudflare.deleteDnsRecord(zoneId, record.id));
      undo.push(async () => {
        const { name, content, type, ttl, proxied, comment, tags, settings } = record;
        const replacement = await call(`restore DNS for ${hostname}`, () => this.cloudflare.createDnsRecord(zoneId, { name, content, type, ttl, proxied, comment, tags, settings }));
        if (!replacement.id) throw new Error('Cloudflare did not return a restored DNS ID');
        restored.set(record.id, replacement.id);
      });
    }
    return ids.length ? JSON.stringify(ids) : null;
  }

  private async verifyDns({ hostname, zoneId, record }: HostPlan) {
    const dns = await call(`verify DNS for ${hostname}`, () => this.cloudflare.getDnsRecords(zoneId, hostname));
    const matches = dns.filter(item => storedHostname(item.name) === hostname);
    if (record ? matches.length !== 1 || matches[0].id !== record.id || matches[0].type !== record.type ||
      storedHostname(matches[0].content || '') !== storedHostname(record.content || '') : matches.length > 0) {
      throw new ConflictException(`DNS for ${hostname} changed during this edit. Reload and retry.`);
    }
  }

  private async planAccess(current: StoredApplication, input: UpdateApplicationData, state: EditFields): Promise<AccessPlan> {
    const mode = input.accessMode ?? (input.accessAppId ? 'link' : input.createAccess || input.policy ? 'configure' : 'keep');
    if (!['keep', 'unlink', 'link', 'configure'].includes(mode)) throw new BadRequestException('Choose a valid Access option.');
    if (current.exposureType === Exposure.PUBLIC_WITH_ACCESS && state.exposureType === Exposure.PUBLIC &&
      (mode !== 'configure' || input.policy?.type !== 'OPEN')) {
      throw new BadRequestException('Configure the current Access app and select Clear policies to make this application public.');
    }
    if (mode === 'unlink') {
      if (state.exposureType === Exposure.PUBLIC_WITH_ACCESS) throw new BadRequestException('A protected application needs an Access app and policy.');
      return { id: null };
    }
    if (mode === 'link') {
      const id = identifier(input.accessAppId, 'Access application');
      const claimed = await this.db.application.findUnique({ where: { accessAppId: id }, select: { id: true } });
      if (claimed && claimed.id !== current.id) throw new ConflictException('That Access app is already linked in CloudGate.');
      const selected = await call('read the selected Access application', () => this.cloudflare.getAccessApp(id));
      if (selected.id !== id) throw new ConflictException('Cloudflare returned a different Access application.');
      if (state.exposureType === Exposure.PUBLIC_WITH_ACCESS) validateProtection(selected, state.hosts);
      return { id };
    }

    if (state.exposureType === Exposure.LOCAL && mode === 'keep') return { id: current.accessAppId };
    const managed = current.exposureType !== Exposure.LOCAL;
    const updatesRemote = mode === 'configure' || (mode === 'keep' && !!current.accessAppId && managed &&
      (state.exposureChanged || state.name !== current.name || state.logoUrl !== current.logoUrl || state.publicRoutingChanged || state.originChanged));
    if (!updatesRemote) {
      if (state.exposureType === Exposure.PUBLIC_WITH_ACCESS && (!current.accessAppId || state.exposureChanged || state.publicRoutingChanged)) {
        throw new BadRequestException('Configure or link Access to protect the selected hostnames.');
      }
      return { id: current.accessAppId };
    }

    const previous = current.accessAppId
      ? await call('read the existing Access app', () => this.cloudflare.getAccessApp(current.accessAppId!)) : undefined;
    if (previous && previous.id !== current.accessAppId) throw new ConflictException('Cloudflare returned a different Access application.');
    if (previous && previous.type !== 'self_hosted' && previous.type !== 'bookmark') {
      if (mode === 'keep' && !state.exposureChanged && !state.publicRoutingChanged) return { id: current.accessAppId };
      throw new ConflictException('This type of Access app must be edited in Cloudflare.');
    }
    const changesPublicScope = state.previousHosts.length && (state.exposureChanged || state.hostsChanged || mode === 'configure');
    const previousHosts = state.previousHosts.map(storedHostname);
    if (previous && changesPublicScope && (previous.destinations?.some(item => item.type !== 'public') ||
      publicAccessUris(previous).some(uri => !previousHosts.includes(exactHostname(uri))))) {
      throw new ConflictException('The Access app covers additional destinations. Reconcile its scope in Cloudflare before changing routes or policies.');
    }
    const payload: CloudflareAccessApplication = previous ? accessPayload(previous) : { type: 'self_hosted', name: state.name };
    payload.name = state.name;
    if (state.logoUrl !== current.logoUrl || !previous) payload.logo_url = /^https?:\/\//i.test(state.logoUrl || '') ? state.logoUrl! : '';
    if (input.policy !== undefined) {
      if (!input.policy || !['OPEN', 'RESTRICTED'].includes(input.policy.type)) throw new BadRequestException('Choose a valid Access policy.');
      if (input.policy.type === 'RESTRICTED') {
        const policyId = identifier(input.policy.policyId, 'Access policy');
        const policy = await call('verify the Access policy', () => this.cloudflare.getAccessPolicy(policyId));
        if (policy.id !== policyId) throw new ConflictException('Cloudflare returned a different policy.');
        payload.policies = [{ id: policyId }];
      } else payload.policies = [];
    }
    if (!previous || state.exposureChanged || state.hostsChanged || mode === 'configure') {
      if (state.hosts.length) {
        payload.type = state.exposureType === Exposure.PUBLIC && !payload.policies?.length ? 'bookmark' : 'self_hosted';
        payload.destinations = payload.type === 'self_hosted' ? state.hosts.map(uri => ({ type: 'public', uri })) : undefined;
        payload.domain = state.hosts[0];
        payload.self_hosted_domains = undefined;
        payload.allow_authenticate_via_warp = false;
      } else if (input.accessDestination?.trim() || !previous || state.exposureChanged || !previous.destinations?.some(item => item.type === 'private')) {
        payload.type = 'self_hosted';
        payload.destinations = [getPrivateAccessDestination(input.accessDestination?.trim() || state.destinationUrl)];
        payload.domain = undefined;
        payload.self_hosted_domains = undefined;
        payload.allow_authenticate_via_warp = true;
      }
    } else if (state.exposureType === Exposure.WARP && state.originChanged) {
      payload.destinations = [getPrivateAccessDestination(state.destinationUrl)];
    }
    if (state.exposureType === Exposure.PUBLIC_WITH_ACCESS) validateProtection(payload, state.hosts);
    return { id: current.accessAppId, previous, payload: accessPayload(payload) };
  }

  private async applyAccess(plan: AccessPlan, undo: Undo[]) {
    const { payload } = plan;
    if (!payload) return plan.id ?? null;
    if (plan.id && plan.previous) {
      const id = plan.id;
      const before = accessPayload(plan.previous);
      if (same(before, payload)) return id;
      const live = await call('verify the Access application before updating it', () => this.cloudflare.getAccessApp(id));
      if (!same(before, accessPayload(live))) throw new ConflictException('The Access app changed during this edit. Reload and retry.');
      const applied = await call('update the existing Access application', () => this.cloudflare.updateAccessApp(id, payload));
      undo.push(async () => {
        const current = await call('verify the Access app before restoring it', () => this.cloudflare.getAccessApp(id));
        if (!applied || applied.updated_at !== current.updated_at || !same(accessPayload(applied), accessPayload(current))) throw new Error('Access app changed after the update');
        await call('restore the Access application', () => this.cloudflare.updateAccessApp(id, before));
      });
      if (applied?.id !== id || applied.type !== payload.type) throw new BadGatewayException('Cloudflare could not preserve the Access application with the requested type.');
      return id;
    }
    const created = await call('create the Access application', () => this.cloudflare.createAccessApp(payload));
    if (!created?.id) throw new BadGatewayException('Cloudflare did not return the Access app ID. Check Cloudflare before retrying.');
    const id = created.id;
    undo.push(() => call('remove the new Access app', () => this.cloudflare.deleteAccessApp(id)));
    return id;
  }

  private async checkPrivateRoute(origin: string, tunnel: string) {
    if (!tunnel) return; // Hostname routing and other connectors can be managed outside CloudGate.
    validateLocalDestination(origin, 'URI');
    const host = new URL(origin).hostname.replace(/^\[|\]$/g, '');
    const version = isIP(host);
    if (!version) {
      await call('verify the selected private tunnel', () => this.cloudflare.getTunnelConfig(tunnel));
      return;
    }
    const family = version === 4 ? 'ipv4' : 'ipv6';
    const routes = await call('read Cloudflare private routes', () => this.cloudflare.getPrivateNetworks());
    const covered = routes.some(route => {
      if (route.deleted_at || route.tunnel_id !== tunnel || !route.network) return false;
      const [network, prefix] = route.network.split('/');
      if (!network || !prefix || !/^\d+$/.test(prefix) || Number(prefix) > (version === 4 ? 32 : 128) || isIP(network) !== version) return false;
      const ranges = new BlockList();
      ranges.addSubnet(network, Number(prefix), family);
      return ranges.check(host, family);
    });
    if (!covered) throw new ConflictException('The selected tunnel has no private route for this IP. Configure a route in Cloudflare first.');
  }
}

function editFields(current: StoredApplication, input: UpdateApplicationData) {
  const name = input.name === undefined ? current.name : typeof input.name === 'string' ? input.name.trim() : '';
  const logo = input.logoUrl === undefined ? current.logoUrl : typeof input.logoUrl === 'string' ? normalizeServerLogoUrl(input.logoUrl) : undefined;
  if (!name || logo === undefined) throw new BadRequestException('Enter a name and a valid logo URL.');
  const logoUrl = logo || null;
  const exposureType = input.exposureType ?? current.exposureType as Exposure;
  if (!Object.values(Exposure).includes(exposureType) && exposureType !== current.exposureType) throw new BadRequestException('Choose a valid exposure.');
  const exposureChanged = exposureType !== current.exposureType;
  const destinationUrl = input.destinationUrl === undefined ? current.destinationUrl : typeof input.destinationUrl === 'string' ? input.destinationUrl.trim() : '';
  const destinationType = input.destinationType ?? current.destinationType;
  const originChanged = destinationUrl !== current.destinationUrl || destinationType !== current.destinationType;
  if (originChanged || exposureChanged) {
    if (destinationType !== 'URI' && destinationType !== 'IP') throw new BadRequestException('Choose a valid origin type.');
    validateLocalDestination(destinationUrl, destinationType);
  }
  if (input.accessDestination !== undefined && typeof input.accessDestination !== 'string') throw new BadRequestException('Enter a valid private Access destination.');
  const previousTunnel = parseStoredList(current.tunnelId)[0] || '';
  const tunnelId = exposureType === Exposure.LOCAL ? '' : input.tunnelId === undefined ? previousTunnel : input.tunnelId === '' ? '' : identifier(input.tunnelId, 'tunnel');
  const tunnelChanged = tunnelId !== previousTunnel;
  const previousHosts = parseStoredList(current.publicUrl);
  if (input.publicUrl !== undefined && (!Array.isArray(input.publicUrl) || input.publicUrl.some(url => typeof url !== 'string'))) {
    throw new BadRequestException('Enter a list of public hostnames.');
  }
  const publicExposure = exposureType === Exposure.PUBLIC || exposureType === Exposure.PUBLIC_WITH_ACCESS;
  const hosts = publicExposure ? (input.publicUrl ?? previousHosts).map(storedHostname) : [];
  if (new Set(hosts).size !== hosts.length) throw new BadRequestException('Each public hostname must be unique.');
  const oldPublicExposure = current.exposureType === Exposure.PUBLIC || current.exposureType === Exposure.PUBLIC_WITH_ACCESS;
  const hostsChanged = (publicExposure || oldPublicExposure) && !same([...hosts].sort(), previousHosts.map(storedHostname).sort());
  const publicRoutingChanged = (oldPublicExposure || publicExposure) && (hostsChanged || tunnelChanged || originChanged);
  if (publicExposure && (publicRoutingChanged || exposureChanged) && !hosts.length) throw new BadRequestException('Add at least one public hostname.');
  if (oldPublicExposure && previousHosts.length && (tunnelChanged || previousHosts.some(url => !hosts.includes(storedHostname(url))) ||
      (current.exposureType === Exposure.PUBLIC_WITH_ACCESS && exposureType === Exposure.PUBLIC)) && input.confirmRoutingChange !== true) {
    throw new BadRequestException('Confirm that you want to change existing publication or protection before saving.');
  }
  if (publicRoutingChanged && publicExposure) (input.publicUrl ?? previousHosts).forEach(hostname);
  return { name, logoUrl, exposureType, exposureChanged, destinationType, destinationUrl, originChanged, tunnelId, tunnelChanged, previousHosts: oldPublicExposure ? previousHosts : [], hosts, hostsChanged, publicRoutingChanged };
}

type EditFields = ReturnType<typeof editFields>;

function identifier(value: unknown, label: string) {
  if (typeof value !== 'string' || !/^[\w-]{1,64}$/.test(value)) throw new BadRequestException(`Choose a valid ${label}.`);
  return value;
}

function storedHostname(value: string) {
  return value.trim().replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0].replace(/\.$/, '').toLowerCase();
}

function hostname(value: string) {
  const host = storedHostname(value);
  if (!/^(?:https?:\/\/)?[^/:?#]+\/?$/i.test(value.trim()) || host.length > 253 || !host.includes('.') ||
      !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new BadRequestException('Enter valid public hostnames without paths, ports, or wildcards.');
  }
  return host;
}

function validateProtection(app: CloudflareAccessApplication, hosts: string[]) {
  const destinations = publicAccessUris(app).map(exactHostname);
  if (app.type !== 'self_hosted' || !app.policies?.length || !hosts.every(host => destinations.includes(host))) {
    throw new BadRequestException('The Access app must have a policy and cover every protected hostname.');
  }
}

function publicAccessUris(app: CloudflareAccessApplication) {
  if (app.destinations?.length) return app.destinations.flatMap(item => item.type === 'public' && item.uri ? [item.uri] : []);
  return [...(app.self_hosted_domains || []), ...(app.domain ? [app.domain] : [])];
}

function exactHostname(value: string) {
  try { return hostname(value); } catch { return ''; }
}

function accessPayload(value: CloudflareAccessApplication) {
  if (value.type === 'bookmark') {
    const { type, name, domain, logo_url, app_launcher_visible, policies, tags } = value;
    return { type, name, domain, logo_url, app_launcher_visible, policies, tags };
  }
  const { id: _id, uid: _uid, aud: _aud, created_at: _created, updated_at: _updated, ...payload } = value;
  return payload;
}

function same(a: unknown, b: unknown) {
  const sort = (_key: string, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;
  return JSON.stringify(a, sort) === JSON.stringify(b, sort);
}

async function call<T>(action: string, request: () => Promise<CloudflareResponse<T>>): Promise<T> {
  try {
    const response = await request();
    if (!response.success) throw new Error('Cloudflare reported failure');
    return response.result;
  } catch { throw new BadGatewayException(`CloudGate could not ${action}. Check Cloudflare permissions and try again.`); }
}
