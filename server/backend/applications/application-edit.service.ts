import { BadGatewayException, BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Application as StoredApplication } from '@prisma/client';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplication, CloudflareAccessApplicationWrite, CloudflareAccessPolicy, CloudflareAppPrivateDestination, CloudflareDNSRecord, CloudflareIngressRule, CloudflareResponse, CloudflareTunnelConfig } from '../cloudflare/cloudflare.types';
import { PrismaService } from '../prisma.service';
import { normalizeServerLogoUrl } from '../shared/server-branding';
import { ApplicationExposureTypeEnum as Exposure, type ApplicationDnsSource, type ApplicationDnsTarget, type CreateApplicationData, type UpdateApplicationData } from '../shared/types';
import { applicationDnsComment, hostname, ownsApplicationDnsRecord, pointsToTunnel, storedHostname, zoneFor } from '../dns/application-dns';
import { getPrivateAccessDestination, parseStoredList, validateLocalDestination } from './application-fields';
import { assertApplicationAssignmentsAvailable, newApplicationAssignments } from './application-assignments';
import { findWarpRoute, matchesWarpDestination, provisionWarpRoute, verifyWarpTunnel, warpAccessDestination, warpOrigin } from './application-private-routing';
import { loginMethodsPayload, supportsLoginMethods } from './application-login-methods';
import { policyJson, policyWriteList, preparePolicySet, readApplicationPolicySettings, requireReusablePolicy } from './application-policy-set';
import { rememberResources, type ManagedApplicationResource } from './application-resources';
import { accessPayload, ApplicationRollbackService, same, type ApplicationChange } from './application-rollback.service';
import { AccessGrantsService } from '../mail/access-grants.service';

type TunnelConfig = CloudflareTunnelConfig['config'];
export type AccessPlan = { id?: string | null; previous?: CloudflareAccessApplication; payload?: CloudflareAccessApplicationWrite; verifyLoginMethods?: boolean; policySet?: Awaited<ReturnType<typeof preparePolicySet>> };
type AccessProtection = { hosts: string[]; policyId?: string };
type WarpAccessPlan = { plan: AccessPlan; verify?: { destination: CloudflareAppPrivateDestination; policyIds: string[]; allowAllNetworks: boolean } };
type HostPlan = { hostname: string; zoneId: string; record?: CloudflareDNSRecord; reused?: boolean };
type DnsSelection = { source?: ApplicationDnsSource; target?: ApplicationDnsTarget };

@Injectable()
export class ApplicationEditService {
  private editing = false;
  readonly rollback: ApplicationRollbackService;

  constructor(private readonly db: PrismaService, private readonly cloudflare: CloudflareService, private readonly grants?: AccessGrantsService) {
    this.rollback = new ApplicationRollbackService(db, cloudflare);
  }

  async update(id: string, input: UpdateApplicationData, dnsSelection?: DnsSelection) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Enter valid application settings.');
    return this.withApplicationChange(async () => {
      const current = await this.db.application.findUnique({ where: { id } });
      if (!current) throw new NotFoundException('Application not found.');
      if (current.deletionProgress) throw new ConflictException('Finish the pending application deletion before editing this app.');
      if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== current.updatedAt.toISOString()) {
        throw new ConflictException('This application changed. Reload its settings before saving.');
      }
      return this.save(current, input, false, dnsSelection);
    });
  }

  async createPublished(input: CreateApplicationData) {
    const now = new Date();
    const draft: StoredApplication = {
      id: randomUUID(), name: '', logoUrl: null, nameManagedLocally: true, logoManagedLocally: true,
      publicUrl: null, dnsRecordId: null, sharedPublicHostnames: null, accessAppId: null, tunnelId: null,
      managedResources: null, deletionProgress: null,
      destinationUrl: '', destinationType: 'URI', exposureType: Exposure.LOCAL, createdAt: now, updatedAt: now,
    };
    return this.withApplicationChange(() => this.save(draft, input, true));
  }

  async withApplicationChange<T>(change: () => Promise<T>, recovering = false) {
    if (this.editing) throw new ConflictException('Another application change is in progress. Try again shortly.');
    this.editing = true;
    try {
      if (!recovering) await this.rollback.assertAvailable();
      return await change();
    } finally {
      this.editing = false;
    }
  }

  async recoveryStatus() {
    return this.editing ? null : this.rollback.pending();
  }

  private async save(current: StoredApplication, input: UpdateApplicationData, creating = false, dnsSelection?: DnsSelection) {
    const where = { id: current.id, updatedAt: current.updatedAt };
    const state = editFields(current, input);
    const protectedApp = state.exposureType === Exposure.PUBLIC_WITH_ACCESS;
    const warp = state.exposureType === Exposure.WARP;
    if (warp && input.publicUrl?.length) throw new BadRequestException('WARP applications use a private origin and tunnel.');
    if (input.policy !== undefined && input.policySet !== undefined) throw new BadRequestException('Choose one Access policy configuration.');
    if (creating && protectedApp && input.policySet === undefined && (input.policy?.type !== 'RESTRICTED' || !input.policy.policyId)) {
      throw new BadRequestException('Select a reusable Cloudflare Access policy to publish a protected application.');
    }
    const previous = creating ? undefined : current;
    const assignments = newApplicationAssignments(state.destinationUrl, state.hosts, previous);
    await assertApplicationAssignmentsAvailable(this.db, assignments, previous?.id);
    const policyId = creating && protectedApp && input.policy ? await requireReusablePolicy(this.cloudflare, input.policy.policyId) : undefined;
    const knownShared = parseStoredList(current.sharedPublicHostnames).filter(host => state.hosts.includes(host));
    const verifyShared = (knownShared.length || state.previousHosts.length) &&
      (state.exposureChanged || input.policy || input.policySet !== undefined || input.accessMode === 'configure');
    const routing = state.publicRoutingChanged || verifyShared || dnsSelection ? await this.planPublicRouting(current, state, dnsSelection) : undefined;
    const warpRouteChanged = warp && (state.exposureChanged || state.originChanged || state.tunnelChanged);
    const warpTarget = warp && (warpRouteChanged || input.policy?.type === 'RESTRICTED' || input.policySet !== undefined || input.accessMode === 'configure' || input.accessMode === 'link')
      ? warpOrigin(state.destinationUrl, state.destinationType === 'CIDR') : undefined;
    if (warpRouteChanged && warpTarget) {
      await verifyWarpTunnel(this.cloudflare, state.tunnelId);
      await findWarpRoute(this.cloudflare, warpTarget, state.tunnelId);
    }
    const borrowed = new Set(routing ? [...routing.next.values()].filter(host => host.reused).map(host => host.hostname) : knownShared);
    if (input.loginMethods !== undefined && (borrowed.size || routing?.retainedHosts.size)) {
      throw new ConflictException('Manage login methods for existing shared Access coverage in Cloudflare.');
    }
    if (routing && borrowed.size && protectedApp) {
      if (input.policySet !== undefined && input.policySet?.mode !== 'reusable') {
        throw new ConflictException('Adopted hostnames need reusable policies already attached in Cloudflare.');
      }
      const requested = input.policySet ? await preparePolicySet(this.cloudflare, input.policySet) : undefined;
      await this.verifySharedProtection([...routing.next.values()].filter(host => host.reused), policyId ?? input.policy?.policyId,
        requested?.policies.map(policy => policy.id!));
    }
    if (routing && [...routing.next.keys()].some(host => routing.retainedHosts.has(host) && !borrowed.has(host)) &&
        (state.exposureChanged || input.policy || input.policySet !== undefined || input.accessMode === 'configure')) {
      throw new ConflictException('The existing Access settings for a hostname shared with another application must be kept.');
    }
    const localHosts = state.hosts.filter(host => !borrowed.has(host));
    const warpAccess = warp ? await this.planWarpAccess(current, input, state, warpTarget) : undefined;
    const baseAccess = warpAccess?.plan ?? (creating
      ? this.planPublishedCreation(state, localHosts, policyId ?? input.policy?.policyId)
      : await this.planAccess(current, input, state, localHosts, routing?.retainedHosts));
    const policyAccess = protectedApp && borrowed.size && !localHosts.length && !baseAccess.id
      ? baseAccess : await this.planPolicies(baseAccess, input.policySet);
    if (input.policySet !== undefined && (protectedApp || warp) && policyAccess.payload && !policyAccess.payload.policies?.length) {
      throw new BadRequestException('Attach at least one Access policy to this application.');
    }
    const access = await this.planLoginMethods(policyAccess, input.loginMethods);
    const protection = protectedApp && localHosts.length && (creating || state.publicRoutingChanged || input.policy || input.policySet !== undefined)
      ? { hosts: localHosts, policyId: policyId ?? input.policy?.policyId } : undefined;

    const changes = this.rollback.start(state.name, previous?.id);
    const previousGrants = access.payload?.policies && await this.grants?.snapshot(access.id);
    try {
      // Retire old routes before moving Access coverage. Install new routes only after Access is ready.
      if (routing) await this.applyIngress(routing, changes, 'retire');
      const accessAppId = await this.applyAccess(access, changes);
      const createdResources: ManagedApplicationResource[] = [];
      if (accessAppId && !access.id) createdResources.push({ kind: 'access', id: accessAppId });
      if (protection) await this.confirmProtection(accessAppId, protection);
      if (warpAccess?.verify && accessAppId) {
        const live = await call('verify the private Access destination', () => this.cloudflare.getAccessApp(accessAppId));
        const { destination, policyIds, allowAllNetworks } = warpAccess.verify;
        if (live?.id !== accessAppId || !live.allow_authenticate_via_warp || !hasWarpDestination(live, destination, allowAllNetworks) ||
            !policyIds.every(id => live.policies?.some(policy => policy.id === id))) {
          throw new BadGatewayException('Cloudflare did not confirm the required policy and private destination for WARP.');
        }
      }
      if (warpRouteChanged && warpTarget) {
        const route = await provisionWarpRoute(this.cloudflare, warpTarget, state.tunnelId, changes);
        if (route) createdResources.push(route);
      }
      if (routing) await this.applyIngress(routing, changes, 'publish');
      const dnsRecordId = routing ? await this.applyDns(routing, current, changes) : current.dnsRecordId;
      if (routing?.newTunnel && [...routing.next.values()].some(host => host.reused || routing.retainedHosts.has(host.hostname))) {
        const tunnelId = routing.newTunnel;
        const config = await call('verify shared ingress', () => this.cloudflare.getTunnelConfig(tunnelId));
        for (const host of routing.next.values()) {
          if (!host.reused && !routing.retainedHosts.has(host.hostname)) continue;
          const rule = findRoute(config?.config?.ingress ?? [], host.hostname);
          if (!rule || !sameOrigin(rule.service, state.destinationUrl)) throw new ConflictException('Shared ingress changed during this operation. Try again.');
        }
      }
      const data = {
        name: state.name, logoUrl: state.logoUrl, destinationType: state.destinationType, destinationUrl: state.destinationUrl,
        nameManagedLocally: current.nameManagedLocally || state.name !== current.name,
        logoManagedLocally: current.logoManagedLocally || input.logoUrl !== undefined,
        exposureType: state.exposureType, accessAppId, dnsRecordId,
        tunnelId: state.tunnelChanged || state.exposureChanged ? state.tunnelId || null : current.tunnelId,
        publicUrl: state.publicRoutingChanged ? JSON.stringify(state.hosts) : current.publicUrl,
        sharedPublicHostnames: routing ? (borrowed.size ? JSON.stringify([...borrowed]) : null) : current.sharedPublicHostnames,
        managedResources: rememberResources(current.managedResources, createdResources),
      };
      const emails = previousGrants ? await this.grants?.prepare(previousGrants, accessAppId, state.name) : undefined;
      return await this.db.$transaction(async db => {
        await assertApplicationAssignmentsAvailable(db, assignments, previous?.id);
        if (creating) {
          const saved = await db.application.create({ data: { id: current.id, ...data } });
          if (emails?.length) await this.grants?.enqueue(db, emails);
          await changes.commit(db);
          return saved;
        }
        const saved = await db.application.updateMany({ where, data });
        if (!saved.count) throw new ConflictException('This application changed while saving. Reload and try again.');
        if (emails?.length) await this.grants?.enqueue(db, emails);
        await changes.commit(db);
        return db.application.findUniqueOrThrow({ where: { id: current.id } });
      });
    } catch (error) {
      await changes.rollback(this.rollback);
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException('CloudGate could not save the application. Applied Cloudflare changes were rolled back.', { cause: error });
    }
  }

  private planPublishedCreation(state: EditFields, ownedHosts: string[], policyId?: string): AccessPlan {
    if (!ownedHosts.length) return {};
    const isPublic = state.exposureType === Exposure.PUBLIC;
    return { payload: {
      name: state.name, type: isPublic ? 'bookmark' : 'self_hosted', domain: ownedHosts[0],
      app_launcher_visible: true, logo_url: /^https?:\/\//i.test(state.logoUrl || '') ? state.logoUrl! : undefined,
      ...(!isPublic && { destinations: ownedHosts.map(uri => ({ type: 'public', uri })) }),
      ...(policyId && { policies: [{ id: identifier(policyId, 'Access policy') }] }),
    } };
  }

  private async planPublicRouting(current: StoredApplication, state: EditFields, dnsSelection?: DnsSelection) {
    const previousHosts = state.previousHosts.map(hostname);
    const oldTunnels = parseStoredList(current.tunnelId);
    if (previousHosts.length && oldTunnels.length !== 1) {
      throw new ConflictException('The existing app needs a single confirmed tunnel mapping before its public routes can be edited.');
    }
    const oldTunnel = previousHosts.length ? oldTunnels[0] : undefined;
    const newTunnel = state.hosts.length ? state.tunnelId : undefined;
    if (state.hosts.length && !newTunnel) throw new BadRequestException('Select a tunnel for the public hostnames.');

    const tunnels = new Map<string, { before: CloudflareTunnelConfig; after: TunnelConfig }>();
    for (const tunnelId of new Set([oldTunnel, newTunnel])) {
      if (!tunnelId) continue;
      const before = await call('read the tunnel ingress', () => this.cloudflare.getTunnelConfig(tunnelId));
      if (before?.source === 'local' || !Array.isArray(before?.config?.ingress)) {
        throw new ConflictException('The tunnel has no readable managed ingress configuration.');
      }
      tunnels.set(tunnelId, { before, after: before.config });
    }
    const old = new Map<string, HostPlan>();
    const next = new Map<string, HostPlan>();
    const savedIds = new Set(parseStoredList(current.dnsRecordId));
    const borrowed = new Set(parseStoredList(current.sharedPublicHostnames).map(storedHostname));
    const retainedHosts = new Set<string>();
    const zones = await call('read Cloudflare DNS zones', () => this.cloudflare.getZones(true));
    const otherApps = await this.db.application.findMany({
      where: { id: { not: current.id } }, select: { publicUrl: true, dnsRecordId: true, destinationUrl: true },
    });
    const otherIds = new Set(otherApps.flatMap(app => parseStoredList(app.dnsRecordId)));
    const otherRoutes = new Map<string, string[]>();
    for (const app of otherApps) {
      for (const host of parseStoredList(app.publicUrl).map(storedHostname)) {
        const origins = otherRoutes.get(host) ?? [];
        origins.push(app.destinationUrl);
        otherRoutes.set(host, origins);
      }
    }

    for (const host of new Set([...previousHosts, ...state.hosts])) {
      const zone = zoneFor(host, zones);
      if (!zone) throw new ConflictException('Cloudflare has no managed DNS zone for ' + host + '.');
      const template = { hostname: host, zoneId: zone.id };
      const dns = await call('read DNS for ' + host, () => this.cloudflare.getDnsRecords(zone.id, host));
      const records = dns.filter(record => storedHostname(record.name) === host);
      const [record] = records;
      const referenced = otherRoutes.has(host) || (record && otherIds.has(record.id));

      if (previousHosts.includes(host)) {
        const readonly = borrowed.has(host) || referenced;
        if (readonly) retainedHosts.add(host);
        const existingIngress = tunnels.get(oldTunnel!)!.before.config.ingress;
        const rule = findRoute(existingIngress, host);
        if (records.length !== 1 || !pointsToTunnel(record, oldTunnel) ||
          (!readonly && !savedIds.has(record.id)) || !rule || (!readonly && !sameOrigin(rule.service, current.destinationUrl))) {
          throw new ConflictException('CloudGate cannot confirm DNS and ingress for ' + host + '. Reconcile this hostname in Cloudflare before editing it.');
        }
        if (!readonly && (!state.hosts.includes(host) || oldTunnel !== newTunnel) && !ownsApplicationDnsRecord(record, current.id, savedIds)) {
          throw new ConflictException(`CloudGate cannot verify ownership of DNS for ${host}. Check the record in Cloudflare before changing it.`);
        }
        old.set(host, { ...template, record });
        if (state.hosts.includes(host)) {
          if (readonly && (oldTunnel !== newTunnel || !sameOrigin(rule.service, state.destinationUrl))) {
            throw new ConflictException(host + ' is shared. It must keep its existing tunnel and origin.');
          }
          next.set(host, { ...template, record, reused: borrowed.has(host) });
        }
        continue;
      }

      const newIngress = tunnels.get(newTunnel!)!.before.config.ingress;
      const rule = findRoute(newIngress, host);
      const hasIngress = newIngress.some(rule => rule.hostname && storedHostname(rule.hostname) === host);
      if (records.length || hasIngress || referenced) {
        const otherOrigins = otherRoutes.get(host) ?? [];
        if (!rule || !sameOrigin(rule.service, state.destinationUrl) ||
            (records.length && (records.length !== 1 || !pointsToTunnel(record, newTunnel))) ||
            otherOrigins.some(origin => origin && !sameOrigin(origin, state.destinationUrl))) {
          throw new ConflictException(host + ' is already in use. Choose its existing tunnel and origin, or select a different hostname.');
        }
        next.set(host, { ...template, record, reused: true });
      } else {
        next.set(host, template);
      }
    }

    if (dnsSelection?.source) {
      const { name, zoneId, recordId } = dnsSelection.source;
      const entry = old.get(name);
      if (entry?.zoneId !== zoneId || entry.record?.id !== recordId || retainedHosts.has(name) ||
        !ownsApplicationDnsRecord(entry.record, current.id, savedIds)) {
        throw new ConflictException(`CloudGate cannot verify ownership of the selected DNS record for ${name}. Reload the application before retrying.`);
      }
    }
    if (dnsSelection?.target) {
      const { name, zoneId } = dnsSelection.target;
      const entry = next.get(name);
      if (entry?.zoneId !== zoneId || entry.reused) {
        throw new ConflictException(`The selected zone or DNS record for ${name} has changed or is already in use.`);
      }
    }

    for (const [tunnelId, tunnel] of tunnels) {
      const existing = tunnel.before.config.ingress;
      const ingress = existing.flatMap(rule => {
        const host = rule.hostname && storedHostname(rule.hostname);
        if (tunnelId !== oldTunnel || !host || !old.has(host) || retainedHosts.has(host)) return [rule];
        return tunnelId === newTunnel && next.has(host) ? [{ ...rule, service: state.destinationUrl }] : [];
      });
      if (tunnelId === newTunnel) {
        for (const [host, entry] of next) {
          if (entry.reused || (tunnelId === oldTunnel && old.has(host))) continue;
          if (ingress.some(rule => rule.hostname && storedHostname(rule.hostname) === host)) {
            throw new ConflictException('The selected tunnel already has ingress for ' + host + '.');
          }
          const original = oldTunnel ? findRoute(tunnels.get(oldTunnel)!.before.config.ingress, host) : undefined;
          const nextMatch = ingress.findIndex(rule => !rule.hostname || wildcardMatches(rule.hostname, host));
          ingress.splice(nextMatch < 0 ? ingress.length : nextMatch, 0, { ...original, hostname: host, service: state.destinationUrl });
        }
      }
      if (!ingress.length || ingress[ingress.length - 1].hostname) ingress.push({ service: 'http_status:404' });
      tunnel.after = { ...tunnel.before.config, ingress };
    }
    return { old, next, oldTunnel, newTunnel, tunnels, retainedHosts };
  }

  private async applyIngress(plan: Awaited<ReturnType<ApplicationEditService['planPublicRouting']>>, changes: ApplicationChange, phase: 'retire' | 'publish') {
    for (const [id, tunnel] of plan.tunnels) {
      const { before } = tunnel;
      if (phase === 'retire' && id !== plan.oldTunnel) continue;
      const after = phase === 'publish' ? tunnel.after : {
        ...before.config,
        ingress: before.config.ingress.filter(rule => {
          const host = rule.hostname && storedHostname(rule.hostname);
          return !host || !plan.old.has(host) || plan.retainedHosts.has(host) || (id === plan.newTunnel && plan.next.has(host));
        }),
      };
      if (same(before.config, after)) continue;
      const current = await call('verify the current tunnel configuration', () => this.cloudflare.getTunnelConfig(id));
      if (before.version !== current.version || !same(before.config, current.config)) {
        throw new ConflictException('Tunnel ingress changed during this edit. Reload and retry.');
      }
      const action = { kind: 'ingress' as const, id, before: before.config, after, version: undefined as number | undefined };
      await changes.record('Restore tunnel ingress (' + id + ')', action);
      const applied = await call('update tunnel ingress', () => this.cloudflare.updateTunnelConfig(id, after));
      tunnel.before = { ...applied, config: applied.config ?? after };
      action.after = tunnel.before.config;
      action.version = applied.version;
      await changes.persist();
    }
  }

  private async applyDns(plan: Awaited<ReturnType<ApplicationEditService['planPublicRouting']>>, current: StoredApplication, changes: ApplicationChange) {
    const ids: string[] = [];
    for (const host of plan.next.values()) {
      const { hostname, zoneId, record } = host;
      const previous = record ?? (plan.old.size === 1 ? [...plan.old.values()][0].record : undefined);
      const suffix = previous?.content && storedHostname(previous.content).endsWith('.fed-cfargotunnel.com') ? 'fed-cfargotunnel.com' : 'cfargotunnel.com';
      const content = `${plan.newTunnel}.${suffix}`;
      if (record) {
        if (host.reused || plan.retainedHosts.has(hostname)) {
          await this.verifyDns(host);
        } else if (plan.newTunnel !== plan.oldTunnel) {
          await this.verifyDns(host);
          await changes.record('Restore DNS for ' + hostname, { kind: 'dns', zoneId, before: record, after: { ...record, content } });
          await call(`update DNS for ${hostname}`, () => this.cloudflare.updateDnsRecord(zoneId, record.id, { content }));
          await this.verifyDns({ ...host, record: { ...record, content } });
        }
        ids.push(record.id);
      } else {
        await this.verifyDns(host);
        const payload = {
          name: hostname, content, type: 'CNAME', ttl: 1, proxied: true, comment: applicationDnsComment(current.id),
        };
        const action = { kind: 'dns' as const, zoneId, after: { ...payload, tags: undefined, settings: undefined }, id: undefined as string | undefined };
        await changes.record('Remove new DNS for ' + hostname, action);
        const created = await call(`create DNS for ${hostname}`, () => this.cloudflare.createDnsRecord(zoneId, payload));
        if (!created.id) throw new BadGatewayException(`Cloudflare did not return a DNS ID for ${hostname}. Check the record in Cloudflare before retrying.`);
        action.id = created.id;
        await changes.persist();
        Object.assign(action.after, await this.verifyDns({ ...host, record: { ...created, ...payload } }));
        await changes.persist();
        ids.push(created.id);
      }
    }
    for (const host of plan.old.values()) {
      const { hostname, record, zoneId } = host;
      if (plan.next.has(hostname) || plan.retainedHosts.has(hostname) || !record) continue;
      await this.verifyDns(host);
      await changes.record('Restore DNS for ' + hostname, { kind: 'dns', zoneId, before: record }, true);
      await call(`remove the previous DNS record for ${hostname}`, () => this.cloudflare.deleteDnsRecord(zoneId, record.id));
    }
    return ids.length ? JSON.stringify(ids) : null;
  }

  private async verifyDns({ hostname, zoneId, record }: HostPlan) {
    const dns = await call(`verify DNS for ${hostname}`, () => this.cloudflare.getDnsRecords(zoneId, hostname));
    const matches = dns.filter(item => storedHostname(item.name) === hostname);
    if (record ? matches.length !== 1 || matches[0].id !== record.id || matches[0].type !== record.type ||
      matches[0].comment !== record.comment || storedHostname(matches[0].content || '') !== storedHostname(record.content || '') : matches.length > 0) {
      throw new ConflictException(`DNS for ${hostname} changed during this edit. Reload and retry.`);
    }
    return matches[0];
  }

  private async verifySharedProtection(hosts: HostPlan[], policyId?: string, policyIds?: string[]) {
    const zoneIds = [...new Set(hosts.map(host => host.zoneId))];
    const results = await Promise.all([
      this.cloudflare.getAllAccessApps(), ...zoneIds.map(zoneId => this.cloudflare.getAllZoneAccessApps(zoneId)),
    ]).catch((error) => { throw new BadGatewayException('CloudGate could not verify Access for the shared hostnames.', { cause: error }); });
    const zoneApps = new Map(zoneIds.map((id, index) => [id, results[index + 1]]));
    const verifiedApps = new Map<string, CloudflareAccessApplication>();
    for (const { hostname, zoneId } of hosts) {
      const apps = [...(zoneApps.get(zoneId) ?? []).map(app => ({ app, zone: zoneId })), ...results[0].map(app => ({ app, zone: undefined }))];
      const matching = [...new Map(apps.map(entry => [entry.app.id, entry])).values()]
        .filter(({ app }) => coversProtectedHosts(app, [hostname]));
      if (!matching.length) throw new ConflictException(hostname + ' has no self-hosted Access app covering the full hostname. Choose Public to reuse this route, or configure Access in Cloudflare first.');
      if (matching.length > 1) throw new ConflictException(hostname + ' matches multiple Cloudflare Access apps. Resolve their overlapping destinations before sharing it.');
      const { app, zone } = matching[0];
      const live = verifiedApps.get(app.id) ?? await call('read the Access app for ' + hostname, () => this.cloudflare.getAccessApp(app.id, zone));
      if (live?.id !== app.id || !coversProtectedHosts(live, [hostname])) {
        throw new ConflictException('Access coverage for ' + hostname + ' changed. Check the existing Access app and try again.');
      }
      verifiedApps.set(app.id, live);
      const policies = live.policies;
      if (!policies?.length) throw new ConflictException('Assign an Access policy to the existing Cloudflare Access app for ' + hostname + ' before sharing it as Protected.');
      if (policyIds && (!policyIds.length || !same(policies.filter(policy => policyIds.includes(policy.id)).map(policy => policy.id), policyIds))) {
        throw new ConflictException(hostname + ' needs the selected policies in the requested order on its existing Access app.');
      }
      if (policyId && !policies.some(policy => policy.id === policyId)) {
        throw new ConflictException(hostname + ' uses a different Access policy. Select a policy already attached to the existing Access app.');
      }
    }
  }

  private async confirmProtection(id: string | null, { hosts, policyId }: AccessProtection) {
    if (!id) throw new BadRequestException('Configure an Access app and policy for the protected hostnames.');
    const app = await call('verify Access coverage and policy before publishing', () => this.cloudflare.getAccessApp(id));
    if (app?.id !== id || !coversProtectedHosts(app, hosts) || !app.policies?.some(policy => !policyId || policy.id === policyId)) {
      throw new BadGatewayException('Cloudflare did not confirm Access coverage and the required policy for every protected hostname.');
    }
  }

  private async planWarpAccess(current: StoredApplication, input: UpdateApplicationData, state: EditFields,
    target?: ReturnType<typeof warpOrigin>): Promise<WarpAccessPlan> {
    const existingId = current.exposureType === Exposure.WARP ? current.accessAppId : null;
    const mode = input.accessMode ?? (input.accessAppId ? 'link' : input.policy?.type === 'RESTRICTED' || input.policySet !== undefined ? 'configure' : 'keep');
    if (!['keep', 'unlink', 'link', 'configure'].includes(mode)) throw new BadRequestException('Choose a valid Access option.');
    if (input.policy !== undefined && (!input.policy || !['OPEN', 'RESTRICTED'].includes(input.policy.type))) {
      throw new BadRequestException('Choose a valid Access policy.');
    }
    if (input.accessDestination !== undefined) throw new BadRequestException('WARP Access uses the application origin and port.');
    if (mode === 'unlink') return { plan: { id: null } };
    if (!target || (mode === 'keep' && !existingId)) return { plan: { id: existingId } };
    const destination = await warpAccessDestination(this.cloudflare, target);
    if (mode === 'link') {
      const selected = await this.readUnclaimedAccess(input.accessAppId, current.id);
      if (!hasWarpDestination(selected, destination) || !selected.policies?.length) {
        throw new BadRequestException('Choose an Access app with a policy for this private origin and port.');
      }
      return { plan: { id: selected.id, previous: selected } };
    }
    if (mode === 'configure' && input.policySet === undefined && input.policy?.type !== 'RESTRICTED' && (!existingId || input.policy?.type === 'OPEN')) {
      throw new BadRequestException('Select a reusable policy to configure Access for this WARP application.');
    }
    const policyId = input.policy?.type === 'RESTRICTED' ? await requireReusablePolicy(this.cloudflare, input.policy.policyId) : undefined;
    const previous = existingId ? await call('read the existing private Access app', () => this.cloudflare.getAccessApp(existingId)) : undefined;
    if (existingId && (previous?.id !== existingId || previous.type !== 'self_hosted' || !previous.destinations?.length ||
      previous.destinations.some(item => item.type !== 'private'))) {
      throw new ConflictException('The existing Access app has destinations that need to be managed in Cloudflare.');
    }
    const policyIds = previous?.policies?.map(policy => policy.id) ?? [];
    const existingDestinations = previous?.destinations ?? [];
    const covered = previous && hasWarpDestination(previous, destination);
    if (input.policySet !== undefined && existingDestinations.some(item => item.type !== 'private' || !matchesWarpDestination(item, destination))) {
      throw new ConflictException('Changing these policies would affect other private destinations. Manage those policies in Cloudflare first.');
    }
    if (policyId && existingDestinations.some(item => item.type !== 'private' || !matchesWarpDestination(item, destination)) &&
      (policyIds.length !== 1 || policyIds[0] !== policyId)) {
      throw new ConflictException('Changing this policy would also affect other private destinations. Manage their policies in Cloudflare first.');
    }
    const payload: CloudflareAccessApplicationWrite = {
      ...previous && accessPayload(previous),
      name: state.name, type: 'self_hosted', allow_authenticate_via_warp: true,
      app_launcher_visible: previous?.app_launcher_visible ?? false,
      ...((!previous || state.logoUrl !== current.logoUrl) && { logo_url: /^https?:\/\//i.test(state.logoUrl || '') ? state.logoUrl! : '' }),
      // Keep protection on previously routed origins, including shared subnet routes.
      destinations: covered ? existingDestinations : [...existingDestinations, destination],
      ...(policyId && { policies: [{ id: policyId }] }),
    };
    return { plan: { id: existingId, previous, payload },
      verify: { destination, policyIds: input.policySet !== undefined ? [] : policyId ? [policyId] : policyIds, allowAllNetworks: !!covered } };
  }

  private async readUnclaimedAccess(value: unknown, applicationId: string) {
    const id = identifier(value, 'Access application');
    const claimed = await this.db.application.findUnique({ where: { accessAppId: id }, select: { id: true } });
    if (claimed && claimed.id !== applicationId) throw new ConflictException('That Access app is already linked in CloudGate.');
    const selected = await call('read the selected Access application', () => this.cloudflare.getAccessApp(id));
    if (selected?.id !== id) throw new ConflictException('Cloudflare returned a different Access application.');
    return selected;
  }

  private async planAccess(current: StoredApplication, input: UpdateApplicationData, state: EditFields, ownedHosts: string[], retainedHosts = new Set<string>()): Promise<AccessPlan> {
    const mode = input.accessMode ?? (input.accessAppId ? 'link' : input.createAccess || input.policy || input.policySet !== undefined ? 'configure' : 'keep');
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
      const selected = await this.readUnclaimedAccess(input.accessAppId, current.id);
      if (state.exposureType === Exposure.PUBLIC_WITH_ACCESS) validateProtection(selected, state.hosts);
      return { id: selected.id, previous: selected };
    }

    if (state.hosts.length && !ownedHosts.length && !current.accessAppId) return { id: null };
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
      if (input.policySet !== undefined && ['ssh', 'rdp', 'vnc'].includes(previous.type) && !state.exposureChanged && !state.publicRoutingChanged) {
        return { id: current.accessAppId, previous };
      }
      if (mode === 'keep' && !state.exposureChanged && !state.publicRoutingChanged) return { id: current.accessAppId };
      throw new ConflictException('This type of Access app must be edited in Cloudflare.');
    }
    const changesPublicScope = state.previousHosts.length && (state.exposureChanged || state.hostsChanged || mode === 'configure');
    const previousHosts = state.previousHosts.map(storedHostname);
    const retainedAccessHosts = previous?.type === 'self_hosted'
      ? publicAccessUris(previous).map(exactHostname).filter(host => retainedHosts.has(host)) : [];
    if (retainedAccessHosts.length && (input.policy !== undefined || input.policySet !== undefined || state.exposureChanged)) {
      throw new ConflictException('The existing Access app protects a shared hostname. Its protection must be kept.');
    }
    if (previous && changesPublicScope && (previous.destinations?.some(item => item.type !== 'public') ||
      publicAccessUris(previous).some(uri => !previousHosts.includes(exactHostname(uri))))) {
      throw new ConflictException('The Access app covers additional destinations. Reconcile its scope in Cloudflare before changing routes or policies.');
    }
    const payload: CloudflareAccessApplicationWrite = previous ? accessPayload(previous) : { type: 'self_hosted', name: state.name };
    payload.name = state.name;
    if (state.logoUrl !== current.logoUrl || !previous) payload.logo_url = /^https?:\/\//i.test(state.logoUrl || '') ? state.logoUrl! : '';
    if (input.policy !== undefined) {
      if (!input.policy || !['OPEN', 'RESTRICTED'].includes(input.policy.type)) throw new BadRequestException('Choose a valid Access policy.');
      if (input.policy.type === 'RESTRICTED') {
        const policyId = await requireReusablePolicy(this.cloudflare, input.policy.policyId);
        payload.policies = [{ id: policyId }];
      } else payload.policies = [];
    }
    if (!previous || state.exposureChanged || state.hostsChanged || mode === 'configure') {
      if (state.hosts.length) {
        const accessHosts = [...new Set([...ownedHosts, ...retainedAccessHosts])];
        if (!accessHosts.length) return { id: current.accessAppId };
        payload.type = state.exposureType === Exposure.PUBLIC && !payload.policies?.length ? 'bookmark' : 'self_hosted';
        payload.destinations = payload.type === 'self_hosted' ? accessHosts.map(uri => ({ type: 'public', uri })) : undefined;
        payload.domain = accessHosts[0];
        payload.self_hosted_domains = undefined;
        payload.allow_authenticate_via_warp = false;
      } else if (input.accessDestination?.trim() || !previous || state.exposureChanged || !previous.destinations?.some(item => item.type === 'private')) {
        payload.type = 'self_hosted';
        payload.destinations = [getPrivateAccessDestination(input.accessDestination?.trim() || state.destinationUrl)];
        payload.domain = undefined;
        payload.self_hosted_domains = undefined;
        payload.allow_authenticate_via_warp = true;
      }
    }
    if (state.exposureType === Exposure.PUBLIC_WITH_ACCESS) {
      if (input.policySet === undefined) validateProtection(payload, ownedHosts);
      else if (!coversProtectedHosts(payload, ownedHosts)) throw new BadRequestException('Access must cover every protected hostname.');
    }
    return { id: current.accessAppId, previous, payload: accessPayload(payload) };
  }

  async planLoginMethods(plan: AccessPlan, input: UpdateApplicationData['loginMethods']): Promise<AccessPlan> {
    if (input === undefined) return plan;
    const previous = plan.previous ?? (plan.id
      ? await call('read current login methods', () => this.cloudflare.getAccessApp(plan.id!)) : undefined);
    if (plan.id && previous?.id !== plan.id) throw new ConflictException('Cloudflare returned a different Access application.');
    const payload = plan.payload ?? previous;
    if (!payload || !supportsLoginMethods(payload)) {
      throw new BadRequestException('Login methods require a supported Cloudflare Access application.');
    }
    return { ...plan, previous, payload: { ...accessPayload(payload), ...await loginMethodsPayload(this.cloudflare, input) },
      verifyLoginMethods: true };
  }

  async planPolicies(plan: AccessPlan, input: UpdateApplicationData['policySet']): Promise<AccessPlan> {
    if (input === undefined) return plan;
    const previous = plan.previous ?? (plan.id
      ? await call('read the Access application', () => this.cloudflare.getAccessApp(plan.id!)) : undefined);
    const payload = plan.payload ?? previous;
    if (!payload || !['self_hosted', 'ssh', 'rdp', 'vnc'].includes(payload.type)) {
      throw new BadRequestException('Choose a supported Access application before configuring its policies.');
    }
    if (plan.id && previous?.id !== plan.id) throw new ConflictException('Cloudflare returned a different Access application.');
    const policySet = await preparePolicySet(this.cloudflare, input, plan.id ?? undefined);
    return { ...plan, previous, policySet, payload: { ...accessPayload(payload), policies: policySet.policies } };
  }

  private async confirmPolicySet(id: string, plan: AccessPlan) {
    if (!plan.policySet) return;
    const live = await readApplicationPolicySettings(this.cloudflare, id);
    const { mode, policies } = plan.policySet;
    const ruleSections = ['include', 'exclude', 'require'] as const;
    if (live.mode !== (policies.length ? mode : 'none') || live.policies.length !== policies.length || policies.some((policy, index) => {
      const actual = live.policies[index];
      if (policy.id && actual.id !== policy.id) return true;
      if (!('include' in policy)) return false;
      return policy.name !== actual.name || policy.decision !== actual.decision ||
        ruleSections.some(section => policyJson(policy[section] ?? []) !== policyJson(actual[section] ?? []));
    })) {
      throw new BadGatewayException('Cloudflare did not confirm the saved Access policies and order.');
    }
  }

  private async confirmLoginMethods(id: string, plan: AccessPlan) {
    if (!plan.verifyLoginMethods) return;
    const live = await call('verify the saved login methods', () => this.cloudflare.getAccessApp(id));
    const expected = plan.payload!;
    if (live?.id !== id || !same([...(live.allowed_idps ?? [])].sort(), [...(expected.allowed_idps ?? [])].sort()) ||
        !!live.auto_redirect_to_identity !== !!expected.auto_redirect_to_identity) {
      throw new BadGatewayException('Cloudflare did not confirm the selected login methods.');
    }
  }

  async applyAccess(plan: AccessPlan, changes: ApplicationChange) {
    let { payload } = plan;
    if (!payload) return plan.id ?? null;
    if (plan.id && plan.previous) {
      const id = plan.id;
      const snapshot = accessPayload(plan.previous);
      if (same(snapshot, payload) && !plan.policySet) return id;
      const live = await call('verify the Access application before updating it', () => this.cloudflare.getAccessApp(id));
      if (!same(snapshot, accessPayload(live))) throw new ConflictException('The Access app changed during this edit. Reload and retry.');
      const initialPolicies = plan.policySet?.previous;
      let previousPolicies = initialPolicies?.policies ?? live.policies;
      if (initialPolicies || (previousPolicies as CloudflareAccessPolicy[] | undefined)?.some(policy =>
        policy.include && policy.reusable === undefined && policy.app_count === undefined)) {
        const latest = await readApplicationPolicySettings(this.cloudflare, id);
        if (initialPolicies && latest.revision !== initialPolicies.revision) {
          throw new ConflictException('The attached policies changed. Reload the application before saving.');
        }
        previousPolicies = latest.policies;
      }
      const before = {
        ...snapshot,
        ...(plan.verifyLoginMethods && {
          allowed_idps: snapshot.allowed_idps ?? [],
          auto_redirect_to_identity: snapshot.auto_redirect_to_identity ?? false,
        }),
        policies: policyWriteList(previousPolicies) ?? (plan.policySet ? [] : undefined),
      };
      if (!plan.policySet && same(payload.policies, snapshot.policies)) payload = { ...payload, policies: before.policies };
      const replacement = payload;
      const action = { kind: 'access' as const, id, before, after: replacement, revision: undefined as string | undefined };
      await changes.record('Restore Access settings for ' + snapshot.name, action);
      const applied = await call('update the existing Access application', () => this.cloudflare.updateAccessApp(id, replacement));
      if (applied?.id !== id || applied.type !== payload.type) throw new BadGatewayException('Cloudflare could not preserve the Access application with the requested type.');
      action.after = { ...accessPayload(applied), policies: replacement.policies ?? applied.policies };
      action.revision = applied.updated_at;
      await changes.persist();
      await this.confirmLoginMethods(id, plan);
      await this.confirmPolicySet(id, plan);
      return id;
    }
    const existing = await this.cloudflare.getAllAccessApps().catch((error) => {
      throw new BadGatewayException('CloudGate could not verify existing Access applications before creating a new one.', { cause: error });
    });
    const existingIds = existing.map(app => app.id);
    const action = { kind: 'access' as const, after: payload, id: undefined as string | undefined, revision: undefined as string | undefined, existingIds };
    await changes.record('Remove new Access app ' + payload.name, action);
    const response = await this.cloudflare.createAccessApp(payload);
    const created = response.success ? response.result : undefined;
    if (!created?.id) throw new BadGatewayException('Cloudflare did not confirm creation of the Access application. Check Cloudflare before retrying.');
    const id = created.id;
    action.id = id;
    action.after = { ...accessPayload(created), policies: created.policies ?? payload.policies };
    action.revision = created.updated_at;
    await changes.persist();
    await this.confirmLoginMethods(id, plan);
    await this.confirmPolicySet(id, plan);
    return id;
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

function sameOrigin(a: string, b: string) {
  try { return new URL(a.trim()).href === new URL(b.trim()).href; } catch { return a.trim() === b.trim(); }
}

function wildcardMatches(pattern: string, host: string) {
  return pattern.startsWith('*.') && host.endsWith(pattern.slice(1).toLowerCase());
}

function findRoute(ingress: CloudflareIngressRule[], host: string) {
  const exact = ingress.filter(rule => rule.hostname && storedHostname(rule.hostname) === host);
  if (exact.length !== 1 || exact[0].path) return undefined;
  const first = ingress.find(rule => !rule.hostname || storedHostname(rule.hostname) === host || wildcardMatches(rule.hostname, host));
  return first === exact[0] ? first : undefined;
}

function validateProtection(app: CloudflareAccessApplicationWrite, hosts: string[]) {
  if (!coversProtectedHosts(app, hosts) || !app.policies?.length) {
    throw new BadRequestException('The Access app must have a policy and cover every protected hostname.');
  }
}

function coversProtectedHosts(app: CloudflareAccessApplicationWrite, hosts: string[]) {
  const destinations = publicAccessUris(app).map(exactHostname);
  return app.type === 'self_hosted' && hosts.every(host => destinations.includes(host));
}

function hasWarpDestination(app: CloudflareAccessApplication, destination: CloudflareAppPrivateDestination, allowAllNetworks = true) {
  return app.type === 'self_hosted' && app.destinations?.some(item => item.type === 'private' && matchesWarpDestination(item, destination, allowAllNetworks));
}

function publicAccessUris(app: CloudflareAccessApplicationWrite) {
  if (app.destinations?.length) return app.destinations.flatMap(item => item.type === 'public' && item.uri ? [item.uri] : []);
  return [...(app.self_hosted_domains || []), ...(app.domain ? [app.domain] : [])];
}

function exactHostname(value: string) {
  try { return hostname(value); } catch { return ''; }
}

async function call<T>(action: string, request: () => Promise<CloudflareResponse<T>>): Promise<T> {
  try {
    const response = await request();
    if (!response.success) throw new Error('Cloudflare reported failure');
    return response.result;
  } catch (error) { throw new BadGatewayException(`CloudGate could not ${action}. Check Cloudflare permissions and try again.`, { cause: error }); }
}
