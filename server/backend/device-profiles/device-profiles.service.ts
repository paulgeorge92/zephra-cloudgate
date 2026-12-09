import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareDeviceSettingsProfile, CloudflareResponse } from '../cloudflare/cloudflare.types';
import type { DeviceProfile, DeviceProfileDeletePreview, DeviceProfileFallbackDomain, DeviceProfileInventory, DeviceProfileRegistration, DeviceProfileRoute, DeviceProfileRouting, DeviceProfileType } from '../shared/types';
import { profileFields, profileObject, validateProfileFallback, validateProfileRoutes, validateProfileSettings } from './device-profile-input';

type DeviceProfileClient = Awaited<ReturnType<CloudflareService['createDeviceProfileClient']>>;
const profileUuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

@Injectable()
export class DeviceProfilesService {
  private readonly writes = new Set<string>();

  constructor(private readonly cloudflare: CloudflareService) {}

  async list(): Promise<DeviceProfileInventory> {
    const client = await this.client();
    const [defaultResult, warpResult, browserResult] = await Promise.allSettled([
      this.profile(client, 'default'), this.listType(client, 'warp'), this.listType(client, 'browser_extension'),
    ]);
    const errors: DeviceProfileInventory['errors'] = [];
    const collected = new Map<string, DeviceProfile>();
    for (const [scope, result] of [['default', defaultResult], ['warp', warpResult], ['browser_extension', browserResult]] as const) {
      if (result.status === 'rejected') {
        errors.push({ scope, message: result.reason instanceof HttpException ? result.reason.message : 'Cloudflare could not load these profiles.' });
        continue;
      }
      for (const profile of Array.isArray(result.value) ? result.value : [result.value.profile]) {
        if (!collected.has(profile.id)) collected.set(profile.id, profile);
      }
    }
    return { profiles: [...collected.values()].sort(compareProfiles), errors };
  }

  async findOne(id: string) {
    return (await this.profile(await this.client(), profileId(id))).profile;
  }

  async create(body: unknown) {
    const { type, settings } = profileObject(body);
    if (type !== 'warp' && type !== 'browser_extension') throw new BadRequestException('Select a supported profile type.');
    const proposed = validateProfileSettings(settings, type, false, true);
    const client = await this.client();
    return this.write(client.accountId, `new:${type}:${proposed.name?.toLowerCase()}`, async () => {
      const { result } = await this.request(() => client.create({ ...proposed, profile_type: type }), 'create the device profile', true);
      const id = result?.policy_id;
      if (!id || !profileUuid.test(id)) throw new BadGatewayException('Cloudflare accepted creation without returning a profile ID. Refresh Device Profiles before retrying.');
      return this.verifyProfile(client, id, proposed, type);
    });
  }

  async update(id: string, body: unknown) {
    const client = await this.client();
    const identity = await this.profile(client, profileId(id));
    const { revision, settings } = profileObject(body);
    return this.write(client.accountId, identity.profile.id, async () => {
      const { profile } = await this.profile(client, identity.profile.id);
      this.assertCurrent(profile.revision, revision);
      const proposed = validateProfileSettings(settings, profile.type, profile.isDefault);
      const changed = Object.fromEntries(Object.entries(proposed).filter(([key, value]) => !sameSetting(value, profile.settings[key as keyof typeof proposed])));
      if (!Object.keys(changed).length) return profile;
      await this.request(() => client.update(profile.id, changed), 'save the device profile');
      return this.verifyProfile(client, profile.id, changed, profile.type);
    });
  }

  async getRegistrations(id: string) {
    const client = await this.client();
    const { profile } = await this.profile(client, profileId(id));
    return this.registrations(client, profile);
  }

  async getRouting(id: string) {
    const client = await this.client();
    return this.routing(client, await this.profile(client, profileId(id)));
  }

  async updateRouting(id: string, body: unknown) {
    const { revision, mode, routes } = profileObject(body);
    if (mode !== 'include' && mode !== 'exclude') throw new BadRequestException('Select a Split Tunnel mode.');
    const proposed = validateProfileRoutes(routes);
    const client = await this.client();
    const identity = await this.profile(client, profileId(id));
    return this.write(client.accountId, identity.profile.id, async () => {
      const record = await this.profile(client, identity.profile.id);
      const current = await this.routing(client, record);
      this.assertCurrent(current.revision, revision);
      if (current.mode === mode && sameEntries(current.routes, proposed)) return current;
      await this.request(() => client.update(record.profile.id, mode === 'include' ? { include: proposed } : { exclude: proposed }), 'save Split Tunnels');
      return this.verifyRouting(client, record.profile.id, latest => latest.mode === mode && sameEntries(latest.routes, proposed));
    });
  }

  async updateFallback(id: string, body: unknown) {
    const { revision, domains } = profileObject(body);
    const proposed = validateProfileFallback(domains);
    const client = await this.client();
    const identity = await this.profile(client, profileId(id));
    return this.write(client.accountId, identity.profile.id, async () => {
      const record = await this.profile(client, identity.profile.id);
      const current = await this.routing(client, record);
      this.assertCurrent(current.revision, revision);
      if (sameEntries(current.fallbackDomains, proposed)) return current;
      await this.request(() => client.updateFallback(record.profile.id, proposed), 'save Local Domain Fallback');
      return this.verifyRouting(client, record.profile.id, latest => sameEntries(latest.fallbackDomains, proposed));
    });
  }

  async previewDeletion(id: string) {
    const client = await this.client();
    return this.deletionImpact(client, await this.profile(client, profileId(id)));
  }

  async remove(id: string, body: unknown) {
    const { confirmation, acknowledged } = profileObject(body);
    if (acknowledged !== true || typeof confirmation !== 'string' || !confirmation) {
      throw new BadRequestException('Review and confirm the profile deletion first.');
    }
    const client = await this.client();
    const target = profileId(id);
    return this.write(client.accountId, target, async () => {
      const record = await this.profile(client, target);
      const impact = await this.deletionImpact(client, record);
      if (impact.references.length) throw new ConflictException('Remove the deployment group or DEX test references before deleting this profile.');
      if (!impact.confirmation || impact.confirmation !== confirmation) throw new ConflictException('The profile or its usage changed. Review the deletion again.');
      await this.request(() => client.remove(target), 'delete the device profile');
      for (const wait of [0, 200, 600]) {
        if (wait) await delay(wait);
        try { await this.request(() => client.get(target), 'verify the device profile deletion'); }
        catch (error) { if (error instanceof NotFoundException) return { id: target }; }
      }
      throw new BadGatewayException('Cloudflare accepted deletion but CloudGate could not verify it. Refresh before retrying.');
    });
  }

  private async client(): Promise<DeviceProfileClient> {
    try { return await this.cloudflare.createDeviceProfileClient(); }
    catch (error) { throw new BadGatewayException('CloudGate could not connect using the configured Cloudflare account.', { cause: error }); }
  }

  private async listType(client: DeviceProfileClient, type: DeviceProfileType) {
    const { result } = await this.request(() => client.list(type), `load ${type === 'warp' ? 'WARP' : 'Browser Extension'} profiles`);
    // Cloudflare returns a single page. Its optional total_count is unfiltered.
    const profiles = result ?? [];
    if (!Array.isArray(profiles)) {
      throw new BadGatewayException('Cloudflare returned an invalid profile list.');
    }
    return profiles.map(record => {
      if (!record?.policy_id || !profileUuid.test(record.policy_id) || (record.profile_type && record.profile_type !== type)) {
        throw new BadGatewayException('Cloudflare returned invalid profile identity.');
      }
      return toProfile(client.accountId, record, type);
    });
  }

  private async profile(client: DeviceProfileClient, id: string) {
    let raw: CloudflareDeviceSettingsProfile;
    try { ({ result: raw } = await this.request(() => client.get(id), 'load the device profile')); }
    catch (error) {
      if (id === 'default' || !(error instanceof NotFoundException)) throw error;
      const fallback = await this.profile(client, 'default');
      if (fallback.profile.cloudflareId !== id) throw error;
      return fallback;
    }
    if (!raw || typeof raw !== 'object' || (id !== 'default' && raw.policy_id?.toLowerCase() !== id) ||
        (raw.profile_type && raw.profile_type !== 'warp' && raw.profile_type !== 'browser_extension') ||
        (id === 'default' && raw.profile_type === 'browser_extension')) {
      throw new BadGatewayException('Cloudflare returned a different device profile.');
    }
    const profile = toProfile(client.accountId, raw, raw.profile_type ?? (raw.browser_extension_config ? 'browser_extension' : 'warp'), id === 'default');
    return { raw, profile };
  }

  private async registrations(client: DeviceProfileClient, profile: DeviceProfile): Promise<DeviceProfileRegistration[]> {
    if (!profile.cloudflareId) throw new BadGatewayException('Cloudflare did not return an ID for checking this profile’s registrations.');
    const id = profile.cloudflareId;
    const seen = new Set<string>();
    const active = new Map<string, DeviceProfileRegistration>();
    let cursor: string | undefined;
    let expected: number | undefined;
    for (let page = 0; page < 100; page += 1) {
      const { result, result_info: info } = await this.request(() => client.registrations(id, cursor), 'check active registrations');
      if (!Array.isArray(result) || (expected !== undefined && info?.total_count !== undefined && expected !== info.total_count)) break;
      expected ??= info?.total_count;
      for (const row of result) {
        if (!row.id || !row.device?.id || row.revoked_at || row.deleted_at || (row.policy?.id && row.policy.id.toLowerCase() !== id) || active.has(row.id)) {
          throw new BadGatewayException('Cloudflare returned inconsistent registration data.');
        }
        active.set(row.id, { id: row.id, deviceId: row.device.id, deviceName: row.device.name || row.device.id, email: row.user?.email, lastSeen: row.last_seen_at });
      }
      cursor = info?.cursor || undefined;
      if (!cursor && (expected === undefined || active.size === expected)) return [...active.values()].sort((a, b) => a.id.localeCompare(b.id));
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    }
    throw new BadGatewayException('Cloudflare did not return a complete registration list.');
  }

  private async routing(client: DeviceProfileClient, { raw, profile }: { raw: CloudflareDeviceSettingsProfile; profile: DeviceProfile }): Promise<DeviceProfileRouting> {
    if (profile.type !== 'warp') throw new BadRequestException('Split Tunnels and Local Domain Fallback require a WARP profile.');
    const { result: fallbackDomains } = await this.request(() => client.fallback(profile.id), 'load Local Domain Fallback');
    if (!Array.isArray(fallbackDomains)) throw new BadGatewayException('Cloudflare returned invalid Local Domain Fallback data.');
    const include = Array.isArray(raw.include) ? raw.include : null;
    const exclude = Array.isArray(raw.exclude) ? raw.exclude : null;
    const mode = include && (!exclude || include.length > 0 && exclude.length === 0) ? 'include' :
      exclude && (!include || exclude.length > 0 && include.length === 0) ? 'exclude' : 'unknown';
    const routes = (mode === 'include' ? include : mode === 'exclude' ? exclude : []) ?? [];
    return { mode, routes, fallbackDomains, revision: fingerprint([client.accountId, profile.id, raw.include, raw.exclude, fallbackDomains]) };
  }

  private async deletionImpact(client: DeviceProfileClient, record: { raw: CloudflareDeviceSettingsProfile; profile: DeviceProfile }): Promise<DeviceProfileDeletePreview> {
    const { profile, raw } = record;
    if (profile.isDefault || profile.id === 'default') throw new ConflictException('The Default profile cannot be deleted.');
    const [registrations, groups, tests] = await Promise.all([
      this.registrations(client, profile),
      this.withProviderErrors(() => client.deploymentGroups(), 'check deployment group references'),
      this.withProviderErrors(() => client.dexTests(), 'check DEX test references'),
    ]);
    const id = profile.cloudflareId;
    const dexReferences = new Map<string, string>();
    for (const [index, test] of (raw.target_tests ?? []).entries()) dexReferences.set(test.id || `legacy-test-${index + 1}`, test.name || test.id || 'Unnamed DEX test');
    for (const test of tests) {
      if (test.target_policies?.some(policy => policy.id?.toLowerCase() === id)) dexReferences.set(test.id, test.name || test.id);
    }
    const references: DeviceProfileDeletePreview['references'] = [
      ...groups.filter(group => group.policy_ids?.some(policy => policy.toLowerCase() === id)).map(group => ({ id: group.id, name: group.name || group.id, kind: 'deployment group' as const })),
      ...[...dexReferences].map(([id, name]) => ({ id, name, kind: 'DEX test' as const })),
    ].sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
    return { name: profile.name, registrations, references, confirmation: references.length ? undefined :
      fingerprint([client.accountId, raw, registrations.map(({ id, deviceId }) => [id, deviceId]), references]) };
  }

  private async verifyProfile(client: DeviceProfileClient, id: string, expected: object, type: DeviceProfileType) {
    return this.verify(async () => (await this.profile(client, id.toLowerCase())).profile, profile =>
      profile.type === type && Object.entries(expected).every(([key, value]) => sameSetting(value, profile.settings[key as keyof typeof profile.settings])));
  }

  private verifyRouting(client: DeviceProfileClient, id: string, matches: (value: DeviceProfileRouting) => boolean) {
    return this.verify(async () => this.routing(client, await this.profile(client, id)), matches);
  }

  private async verify<T>(read: () => Promise<T>, matches: (value: T) => boolean) {
    for (const wait of [0, 200, 600]) {
      if (wait) await delay(wait);
      try { const latest = await read(); if (matches(latest)) return latest; }
      catch { /* An accepted Cloudflare write can take a moment to appear. */ }
    }
    throw new BadGatewayException('Cloudflare accepted the change but CloudGate could not verify it. Refresh before retrying.');
  }

  private assertCurrent(current: string, provided: unknown) {
    if (typeof provided !== 'string' || provided !== current) throw new ConflictException('The profile settings changed. Reload and review the latest settings before saving.');
  }

  private async write<T>(account: string, id: string, action: () => Promise<T>) {
    const key = `${account}/${id}`;
    if (this.writes.has(key)) throw new ConflictException('A change is already in progress for this profile.');
    this.writes.add(key);
    try { return await action(); } finally { this.writes.delete(key); }
  }

  private request<T>(read: () => Promise<CloudflareResponse<T>>, operation: string, creating = false) {
    return this.withProviderErrors(async () => {
      const response = await read();
      if (response.success !== true) throw new BadGatewayException(`Cloudflare could not ${operation}.`);
      return response;
    }, operation, creating);
  }

  private async withProviderErrors<T>(action: () => Promise<T>, operation: string, creating = false) {
    try { return await action(); }
    catch (error) {
      if (error instanceof HttpException) throw error;
      if (error instanceof CloudflareRequestError) {
        if (error.status === 404) throw new NotFoundException(`Cloudflare could not ${operation}. The resource or feature was unavailable.`);
        if (error.status === 401 || error.status === 403) throw new ForbiddenException(`Cloudflare denied permission to ${operation}.`);
        if (error.status === 400 || error.status === 422) throw new BadRequestException(error.detail || `Cloudflare could not ${operation}. Review your input.`);
        if (error.status === 409) throw new ConflictException(error.detail || `Cloudflare reported a conflict while trying to ${operation}.`);
        if (creating && (!error.status || error.status >= 500)) {
          throw new BadGatewayException('CloudGate could not confirm profile creation. Refresh Device Profiles before retrying.', { cause: error });
        }
      }
      throw new BadGatewayException(`Cloudflare could not ${operation}. Try again shortly.`, { cause: error });
    }
  }
}

function profileId(id: string) {
  if (id !== 'default' && !profileUuid.test(id)) throw new BadRequestException('Invalid device profile ID.');
  return id.toLowerCase();
}

function toProfile(account: string, raw: CloudflareDeviceSettingsProfile, type: DeviceProfileType, defaultEndpoint = false): DeviceProfile {
  const isDefault = defaultEndpoint || raw.default === true;
  const cloudflareId = raw.policy_id?.toLowerCase();
  const id = isDefault && type === 'warp' ? 'default' : cloudflareId!;
  const settings = Object.fromEntries(profileFields.filter(key => raw[key] != null).map(key => [key, raw[key]]));
  return { id, cloudflareId, type, isDefault, name: raw.name || (isDefault ? 'Default' : 'Unnamed profile'), settings,
    revision: fingerprint([account, id, cloudflareId, type, isDefault, settings]) };
}

function compareProfiles(a: DeviceProfile, b: DeviceProfile) {
  return b.type.localeCompare(a.type) || Number(a.isDefault) - Number(b.isDefault) ||
    (a.settings.precedence ?? Number.MAX_SAFE_INTEGER) - (b.settings.precedence ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item) ?? '';
}

function fingerprint(value: unknown) { return createHash('sha256').update(canonical(value)).digest('hex'); }

function sameSetting(expected: unknown, observed: unknown) {
  return (expected === '' && observed == null) || canonical(expected) === canonical(observed);
}

function sameEntries(a: (DeviceProfileRoute | DeviceProfileFallbackDomain)[], b: (DeviceProfileRoute | DeviceProfileFallbackDomain)[]) {
  const sorted = (entries: typeof a) => entries.map(entry => canonical(Object.fromEntries(Object.entries(entry).filter(([, value]) => value != null && value !== '' && !(Array.isArray(value) && value.length === 0))))).sort();
  return canonical(sorted(a)) === canonical(sorted(b));
}
