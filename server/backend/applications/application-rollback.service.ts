import { BadGatewayException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { ApplicationRollback, Prisma } from '@prisma/client';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareAccessApplicationWrite, CloudflareDNSRecord, CloudflareResponse, CloudflareTunnelConfig } from '../cloudflare/cloudflare.types';
import type { PrismaService } from '../prisma.service';
import type { ApplicationRecovery } from '../shared/types';
import { decrypt, encrypt } from '../utils/crypto.util';
import { policyWriteDefinition } from '../policies/access-policy-fields';
import { parseStoredList } from './application-fields';
import { policyWriteList, readApplicationPolicySettings } from './application-policy-set';
import { canonicalCidr, findWarpRoute } from './application-private-routing';

type Ingress = CloudflareTunnelConfig['config'];
type Access = CloudflareAccessApplicationWrite;
type Dns = Pick<CloudflareDNSRecord, 'name' | 'type' | 'content' | 'ttl' | 'proxied' | 'comment'> &
  Partial<Pick<CloudflareDNSRecord, 'tags' | 'settings'>>;

type RecoveryAction =
  | { kind: 'ingress'; id: string; before: Ingress; after: Ingress; version?: number }
  | { kind: 'dns'; zoneId: string; before?: Dns & { id: string }; after?: Dns; id?: string; replacementId?: string }
  | { kind: 'access'; id?: string; before?: Access; after: Access; revision?: string; existingIds?: string[] }
  | { kind: 'route'; id?: string; tunnelId: string; host: string; cidr?: string };

type Step = { label: string; restoreLast: boolean; done?: boolean; action: RecoveryAction };

class RecoveryConflict extends Error {}

export class ApplicationRollbackService {
  constructor(private readonly db: PrismaService, private readonly cloudflare: CloudflareService) {}

  start(name: string, applicationId?: string) {
    return new ApplicationChange(this.db, this.cloudflare, name, applicationId);
  }

  async pending(): Promise<ApplicationRecovery | null> {
    const row = await this.db.applicationRollback.findUnique({ where: { slot: 1 } });
    return row ? recoverySummary(row) : null;
  }

  async assertAvailable() {
    if (await this.db.applicationRollback.findUnique({ where: { slot: 1 }, select: { id: true } })) {
      throw new ConflictException('Finish the pending rollback on the Applications page before making another application change.');
    }
  }

  async retry(id: string) {
    const row = await this.db.applicationRollback.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('This application rollback is no longer pending.');
    await this.restore(row);
  }

  async restore(row: ApplicationRollback) {
    if (row.accountId !== await this.cloudflare.getConfiguredAccountId()) {
      throw new ConflictException('Reconnect the original Cloudflare account before retrying the application rollback.');
    }
    const steps = readSteps(row);
    const reverse = [...steps].reverse();
    for (const step of [...reverse.filter(step => !step.restoreLast), ...reverse.filter(step => step.restoreLast)]) {
      if (step.done) continue;
      try {
        if (step.action.kind === 'access') {
          const subsequent = reverse.slice(0, reverse.indexOf(step)).filter(item => item.done);
          await this.verifyRoutingRestored(subsequent);
        }
        await this.restoreStep(step.action);
        if (step.action.kind === 'ingress') {
          const { id, before, version } = step.action;
          const earlier = reverse.slice(reverse.indexOf(step) + 1).find(item =>
            item.action.kind === 'ingress' && item.action.id === id && same(item.action.after, before));
          if (earlier?.action.kind === 'ingress') earlier.action.version = version;
        }
        step.done = true;
        await this.db.applicationRollback.update({ where: { id: row.id }, data: { state: serialize(steps), failure: null } });
      } catch (error) {
        const reason = error instanceof RecoveryConflict ? error.message : 'The rollback could not confirm this change. Check Cloudflare connectivity and permissions.';
        await this.db.applicationRollback.update({ where: { id: row.id }, data: { failure: step.label + '. ' + reason } });
        throw new BadGatewayException('Some Cloudflare changes could not be restored. Review the pending rollback on the Applications page.', { cause: error });
      }
    }
    // A recreated DNS record can have a new ID. Keep existing ownership links valid.
    const replacements = new Map(steps.flatMap(({ action }) => action.kind === 'dns' && action.before && action.replacementId
      ? [[action.before.id, action.replacementId] as const] : []));
    try {
      await this.db.$transaction(async db => {
        if (row.applicationId && replacements.size) {
          const current = await db.application.findUniqueOrThrow({ where: { id: row.applicationId } });
          const ids = parseStoredList(current.dnsRecordId);
          if (ids.some(id => replacements.has(id))) {
            const updated = await db.application.updateMany({
              where: { id: current.id, updatedAt: current.updatedAt },
              data: { dnsRecordId: JSON.stringify(ids.map(id => replacements.get(id) ?? id)) },
            });
            if (!updated.count) throw new Error('The application changed during rollback.');
          }
        }
        await db.applicationRollback.delete({ where: { id: row.id } });
      });
    } catch (error) {
      await this.db.applicationRollback.update({ where: { id: row.id }, data: { failure: 'Save the restored application references in SQLite.' } });
      throw new BadGatewayException('Cloudflare rollback finished. Retry from Applications to finish saving the recovery.', { cause: error });
    }
  }

  private async verifyRoutingRestored(steps: Step[]) {
    const ingress = new Map<string, Ingress>();
    for (const { action } of steps) {
      if (action.kind === 'ingress') ingress.set(action.id, action.before);
      if (action.kind === 'route') {
        const target = { host: action.host, cidr: action.cidr };
        if (await findWarpRoute(this.cloudflare, target, action.tunnelId)) {
          throw new RecoveryConflict('A private route is still active. Review WARP routing before retrying.');
        }
      }
    }
    for (const [id, before] of ingress) {
      const live = await result(this.cloudflare.getTunnelConfig(id));
      if (!same(live.config, before)) {
        throw new RecoveryConflict('Tunnel ingress changed after rollback. Review routing before retrying.');
      }
    }
  }

  private async restoreStep(action: RecoveryAction) {
    switch (action.kind) {
      case 'ingress': {
        const live = await result(this.cloudflare.getTunnelConfig(action.id));
        if (same(live.config, action.before)) {
          action.version = live.version;
          return;
        }
        if (!same(live.config, action.after) || (action.version !== undefined && live.version !== action.version)) changed();
        const restored = await result(this.cloudflare.updateTunnelConfig(action.id, action.before));
        if (!same(restored.config, action.before)) changed();
        action.version = restored.version;
        return;
      }
      case 'dns':
        await this.restoreDns(action);
        return;
      case 'access':
        await this.restoreAccess(action);
        return;
      case 'route': {
        const routes = action.cidr ? await this.cloudflare.getAllPrivateNetworks() : await this.cloudflare.getAllPrivateHostnameRoutes();
        const exact = (route: (typeof routes)[number]) => 'network' in route ? canonicalCidr(route.network) === action.cidr :
          'hostname' in route && route.hostname?.toLowerCase().replace(/\.$/, '') === action.host;
        const matches = routes.filter(route => !route.deleted_at && (action.id ? route.id === action.id : exact(route)));
        if (!matches.length) return;
        const [route] = matches;
        if (!action.id) throw new RecoveryConflict('Cloudflare did not confirm the new WARP route ID. Review and remove the unconfirmed route in Cloudflare before retrying.');
        if (route.tunnel_id !== action.tunnelId || !exact(route)) changed();
        if (action.cidr) await result(this.cloudflare.deletePrivateNetwork(action.id));
        else await result(this.cloudflare.deletePrivateHostnameRoute(action.id));
      }
    }
  }

  private async restoreDns(action: Extract<RecoveryAction, { kind: 'dns' }>) {
    const { zoneId, before, after, id } = action;
    const hostname = (before ?? after)!.name;
    const records = (await result(this.cloudflare.getDnsRecords(zoneId, hostname))).filter(record => record.name.toLowerCase() === hostname.toLowerCase());
    if (records.length > 1) changed();
    const live = records[0];
    if (!before) {
      if (!live) return;
      if ((id && live.id !== id) || !dnsMatches(live, after!)) changed();
      await result(this.cloudflare.deleteDnsRecord(zoneId, live.id));
    } else if (after) {
      if (!live || live.id !== before.id) changed();
      if (dnsMatches(live, before)) return;
      if (!dnsMatches(live, after)) changed();
      await result(this.cloudflare.updateDnsRecord(zoneId, before.id, { content: before.content }));
    } else if (live) {
      if (!dnsMatches(live, before)) changed();
      if (live.id !== before.id) action.replacementId = live.id;
    } else {
      const replacement = await result(this.cloudflare.createDnsRecord(zoneId, dnsSettings(before)));
      if (!replacement?.id) throw new Error('Missing restored DNS record ID');
      action.replacementId = replacement.id;
    }
  }

  private async restoreAccess(action: Extract<RecoveryAction, { kind: 'access' }>) {
    const { id, before, after, revision } = action;
    if (!id) {
      const apps = await this.cloudflare.getAllAccessApps();
      if (apps.some(app => !action.existingIds?.includes(app.id) && app.type === after.type && (app.name === after.name ||
        (after.domain && after.domain === app.domain) || (after.destinations?.length && same(after.destinations, app.destinations))))) {
        throw new RecoveryConflict('Cloudflare did not confirm the new Access app ID. Review and remove the unconfirmed app in Cloudflare before retrying.');
      }
      return;
    }
    let live;
    try { live = await result(this.cloudflare.getAccessApp(id)); } catch (error) {
      if (error instanceof CloudflareRequestError && error.status === 404 && !before) return;
      throw error;
    }
    if (!live || live.id !== id) throw new Error('Cloudflare did not return the Access application requested.');
    const current = accessPayload(live);
    let livePolicyIds: Set<string> | undefined;
    if (before?.policies || after.policies) {
      const { policies } = await readApplicationPolicySettings(this.cloudflare, id);
      current.policies = policyWriteList(policies);
      livePolicyIds = new Set(policies.map(policy => policy.id));
    }
    if (accessMatches(current, before)) return;
    if ((revision !== undefined && live.updated_at !== revision) || !accessMatches(current, after)) changed();
    if (!before) {
      await result(this.cloudflare.deleteAccessApp(id));
      return;
    }
    const policies = before.policies?.map(policy => {
      if (!('include' in policy) || !policy.id || !livePolicyIds || livePolicyIds.has(policy.id)) return policy;
      const recreated = { ...policy };
      delete recreated.id;
      return recreated;
    });
    await result(this.cloudflare.updateAccessApp(id, { ...before, policies }));
  }
}

export class ApplicationChange {
  private row?: ApplicationRollback;
  private readonly steps: Step[] = [];

  constructor(private readonly db: PrismaService, private readonly cloudflare: CloudflareService,
    private readonly name: string, private readonly applicationId?: string) {}

  async record(label: string, action: RecoveryAction, restoreLast = false) {
    const step = { label, action, restoreLast };
    this.steps.push(step);
    try {
      if (!this.row) {
        const accountId = await this.cloudflare.getConfiguredAccountId();
        if (!accountId) throw new ConflictException('Configure a Cloudflare account before changing application resources.');
        this.row = await this.db.applicationRollback.create({
          data: { id: randomUUID(), name: this.name, applicationId: this.applicationId, accountId, state: serialize(this.steps) },
        });
      } else {
        await this.persist();
      }
    } catch (error) {
      this.steps.pop();
      throw error;
    }
  }

  async persist() {
    if (this.row) {
      this.row = await this.db.applicationRollback.update({ where: { id: this.row.id }, data: { state: serialize(this.steps) } });
    }
  }

  async commit(db: Prisma.TransactionClient) {
    if (this.row) await db.applicationRollback.delete({ where: { id: this.row.id } });
  }

  async rollback(service: ApplicationRollbackService) {
    if (!this.row) return;
    // Use any confirmed response still in memory if writing its snapshot failed.
    await service.restore({ ...this.row, state: serialize(this.steps) });
  }
}

function readSteps(row: ApplicationRollback): Step[] {
  return JSON.parse(decrypt(row.state));
}

function serialize(steps: Step[]) {
  return encrypt(JSON.stringify(steps));
}

function recoverySummary(row: ApplicationRollback): ApplicationRecovery {
  const steps = readSteps(row);
  return { id: row.id, applicationName: row.name, failure: row.failure, steps: steps.map(({ label, done }) => ({ label, restored: !!done })) };
}

function changed(): never {
  throw new RecoveryConflict('The live Cloudflare resource has changed. Review it in Cloudflare before retrying.');
}

async function result<T>(request: Promise<CloudflareResponse<T>>): Promise<T> {
  const response = await request;
  if (!response.success) throw new Error('Cloudflare rejected the rollback request.');
  return response.result;
}

function dnsSettings(record: Dns): Dns {
  const { name, type, content, ttl, proxied, comment, tags, settings } = record;
  return { name, type, content, ttl, proxied, comment, tags, settings };
}

function dnsMatches(live: Dns, expected: Dns) {
  return Object.entries(dnsSettings(expected)).every(([key, value]) =>
    value === undefined || same(live[key as keyof Dns], value));
}

export function accessPayload(value: Access) {
  if (value.type === 'bookmark') {
    const { type, name, domain, logo_url, app_launcher_visible, policies, tags } = value;
    return { type, name, domain, logo_url, app_launcher_visible, policies, tags };
  }
  const payload = { ...value };
  delete payload.id;
  delete payload.uid;
  delete payload.aud;
  delete payload.created_at;
  delete payload.updated_at;
  return payload;
}

function accessMatches(live: Access, expected?: Access) {
  if (!expected) return false;
  const policies = (value: Access) => (value.policies ?? []).map(policy => 'include' in policy
    ? { ...policyWriteDefinition(policy), require: policy.require ?? [], exclude: policy.exclude ?? [] }
    : { id: policy.id });
  const comparable = (value: Access) => ({
    ...value, policies: policies(value),
    ...(value.type !== 'bookmark' && { allowed_idps: value.allowed_idps ?? [], auto_redirect_to_identity: value.auto_redirect_to_identity ?? false }),
  });
  return same(comparable(live), comparable(expected));
}

export function same(a: unknown, b: unknown) {
  const sort = (_key: string, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;
  return JSON.stringify(a, sort) === JSON.stringify(b, sort);
}
