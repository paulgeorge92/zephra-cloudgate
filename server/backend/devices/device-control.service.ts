import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareDevice, CloudflareDeviceSettingsProfile, CloudflareResponse } from '../cloudflare/cloudflare.types';
import type { DeviceAction, DeviceActionPreview, DeviceAssignmentPreview, DeviceAssignmentRequest, DeviceRevocationPreview, DeviceTagChanges } from '../shared/types';
import { deviceProfileTags } from '../shared/device-profile-fields';

type Client = Awaited<ReturnType<CloudflareService['createDeviceProfileClient']>>;
const reservedKeys = new Set<string>(Object.values(deviceProfileTags));
const tagKeyPattern = /^[^:\s]{1,128}$/;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function deviceRevision(value: unknown) {
  const canonical = JSON.stringify(value, (_key, entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry);
  return createHash('sha256').update(canonical).digest('hex');
}

export async function deviceRequest<T>(operation: string, request: () => Promise<CloudflareResponse<T>>): Promise<CloudflareResponse<T>> {
  try {
    const response = await request();
    if (response.success === true) return response;
  } catch (error) {
    if (error instanceof HttpException) throw error;
    if (error instanceof CloudflareRequestError) {
      if (error.status === 401 || error.status === 403) throw new ForbiddenException(`Cloudflare denied permission to ${operation}.`);
      if (error.status === 404) throw new NotFoundException(`Cloudflare could not find the resource needed to ${operation}.`);
      if (error.status === 409) throw new ConflictException(`Cloudflare reported a conflict while trying to ${operation}. Refresh and review the current state.`);
      if (error.status === 400 || error.status === 422) {
        throw new BadRequestException(error.detail ? `Cloudflare could not ${operation}. ${error.detail}` : `Cloudflare rejected the request to ${operation}.`);
      }
    }
  }
  throw new BadGatewayException(`CloudGate could not confirm that Cloudflare was able to ${operation}. Refresh before retrying.`);
}

export function validTagFilter(value: string) {
  const separator = value.indexOf(':');
  return separator > 0 && validTagKey(value.slice(0, separator)) && validTagText(value.slice(separator + 1));
}

@Injectable()
export class DeviceControlService {
  private readonly busy = new Set<string>();

  constructor(private readonly cloudflare: CloudflareService) {}

  async updateTags(id: string, changes?: DeviceTagChanges) {
    if (!isTagMap(changes?.before) || !isTagMap(changes?.after)) throw new BadRequestException('Provide the original and edited device tags.');
    const { before, after } = changes;
    const changedKeys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter(key => tagValue(before, key) !== tagValue(after, key));
    if (changedKeys.some(key => !validTagKey(key) || reservedKeys.has(key))) {
      throw new BadRequestException('Use a tag key without spaces or a colon. Use Assign profile to change CloudGate profile tags.');
    }
    return this.mutate(id, async client => {
      const current = this.tags(await this.device(client, id));
      const updated = new Map(Object.entries(current));
      for (const key of changedKeys) {
        const live = tagValue(current, key);
        const next = tagValue(after, key);
        if (live !== tagValue(before, key) && live !== next) {
          throw new ConflictException('A tag you edited changed in Cloudflare. Reload the device and review your changes.');
        }
        if (next === undefined) updated.delete(key);
        else updated.set(key, next);
      }
      return this.writeTags(client, id, current, Object.fromEntries(updated));
    });
  }

  async previewAssignment(id: string, input?: DeviceAssignmentRequest): Promise<DeviceAssignmentPreview> {
    return this.assignment(await this.client(), id, input);
  }

  async assign(id: string, input?: DeviceAssignmentRequest & { confirmation: string }) {
    requireConfirmation(input?.confirmation);
    return this.mutate(id, async client => {
      const preview = await this.assignment(client, id, input);
      if (preview.confirmation !== input?.confirmation) throw new ConflictException('Device tags or profile targeting changed. Review the assignment again.');
      if (preview.profileId && preview.proposedMatch !== undefined && preview.proposedMatch !== preview.previousMatch) {
        const profileId = preview.profileId;
        const match = preview.proposedMatch;
        const latest = await this.profile(client, profileId);
        if (latest.match?.trim() !== preview.previousMatch || latest.enabled !== true || latest.precedence !== preview.precedence) {
          throw new ConflictException('The selected profile changed. Review the assignment again.');
        }
        await this.verifyAccount(client);
        await deviceRequest('add the device tag condition to the profile', () => client.update(profileId, { match }));
        const saved = await this.profile(client, profileId);
        if (saved.match?.trim() !== match || saved.enabled !== true) {
          throw new BadGatewayException('CloudGate could not verify the saved profile condition. Review the profile in Cloudflare before retrying.');
        }
      }
      // Read again because the provider replaces the entire tag map.
      const device = await this.device(client, id);
      const current = this.tags(device);
      if (assignmentHash(client.accountId, id, preview, tagValue(current, preview.tag)) !== preview.confirmation) {
        throw new ConflictException('The device assignment tag changed. Review the assignment again.');
      }
      const updated = new Map(Object.entries(current));
      if (preview.profileId) updated.set(preview.tag, preview.profileId);
      else updated.delete(preview.tag);
      return this.writeTags(client, id, current, Object.fromEntries(updated));
    }, typeof input?.profileId === 'string' && uuid.test(input.profileId) ? input.profileId.toLowerCase() : undefined);
  }

  async previewRevocation(id: string, registrationId: string) {
    return this.revocation(await this.client(), id, registrationId);
  }

  async revoke(id: string, registrationId: string, confirmation?: string) {
    requireConfirmation(confirmation);
    return this.mutate(id, async client => {
      const review = await this.revocation(client, id, registrationId);
      if (confirmation !== review.confirmation) throw new ConflictException('The registration details changed. Review it before revoking.');
      if (review.revokedAt) return { revokedAt: review.revokedAt };
      await this.verifyAccount(client);
      await deviceRequest('revoke the WARP registration', () => client.revokeRegistration(registrationId));
      const verified = await this.revocation(client, id, registrationId);
      if (!verified.revokedAt) throw new BadGatewayException('Cloudflare accepted the revocation but has yet to report it. Refresh the registration before retrying.');
      return { revokedAt: verified.revokedAt };
    });
  }

  async previewDeviceAction(id: string, action: string) {
    const operation = deviceAction(action);
    return this.deviceActionReview(await this.client(), id, operation);
  }

  async applyDeviceAction(id: string, action: string, confirmation?: string) {
    const operation = deviceAction(action);
    requireConfirmation(confirmation);
    return this.mutate(id, async client => {
      const review = await this.deviceActionReview(client, id, operation);
      if (!review.confirmation || review.confirmation !== confirmation) {
        throw new ConflictException('The device or its registrations changed. Review the updated device before continuing.');
      }
      await this.verifyAccount(client);
      if (operation === 'delete') await deviceRequest('delete the selected device', () => client.deletePhysicalDevice(id));
      else await deviceRequest('revoke WARP access for the selected device', () => client.revokePhysicalDevice(id));

      for (const backoff of [0, 250, 750]) {
        if (backoff) await delay(backoff);
        const verified = operation === 'delete'
          ? await this.verifyDeviceDeletion(client, id)
          : await this.verifyDeviceRevocation(client, id, review.registrations);
        if (verified) return { id };
      }
      throw new BadGatewayException(operation === 'delete'
        ? 'Cloudflare accepted deletion, but CloudGate could not verify that the device and its registrations were removed. Refresh before retrying.'
        : 'Cloudflare accepted revocation, but CloudGate could not confirm that all reviewed WARP registrations were revoked. Refresh to check for active registrations.');
    });
  }

  private async deviceActionReview(client: Client, id: string, operation: DeviceAction): Promise<DeviceActionPreview> {
    const device = await this.device(client, id);
    const all = await this.readDeviceActionRegistrations(client, id);
    if (all.filter(registration => registration.status === 'active').length !== device.active_registrations) {
      throw new ConflictException('Cloudflare reports a different active registration count. Reload the review to check the current registrations.');
    }
    const registrations = operation === 'revoke' ? all.filter(isActiveWarp) : all.filter(registration => registration.status !== 'deleted');
    const deviceName = device.name || id;
    const confirmation = operation === 'delete' || registrations.length
      ? deviceRevision([client.accountId, operation, id, deviceName, device.created_at, registrations])
      : undefined;
    return { deviceId: id, deviceName, registrations, confirmation };
  }

  private async readDeviceActionRegistrations(client: Client, id: string) {
    type Registration = DeviceActionPreview['registrations'][number];
    const registrations = new Map<string, Registration>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const response = await deviceRequest('read the registrations for this device', () => client.deviceRegistrations(id, cursor));
      if (!Array.isArray(response.result)) throw new BadGatewayException('Cloudflare returned an invalid registration list.');
      for (const record of response.result) {
        const registrationId = typeof record?.id === 'string' && record.id.toLowerCase();
        if (!registrationId || !uuid.test(registrationId) || record.device?.id?.toLowerCase() !== id || registrations.has(registrationId) ||
            (record.registration_type !== 'warp' && record.registration_type !== 'browser_extension')) {
          throw new BadGatewayException('Cloudflare returned an unexpected or duplicate registration. Refresh the impact review.');
        }
        const user = record.user && { id: record.user.id, email: record.user.email, name: record.user.name };
        const status = record.deleted_at ? 'deleted' : record.revoked_at ? 'revoked' : 'active';
        registrations.set(registrationId, { id: registrationId, registration_type: record.registration_type, user, status });
      }
      cursor = response.result_info?.cursor || undefined;
      if (!cursor) return [...registrations.values()].sort((a, b) => a.id.localeCompare(b.id));
      if (cursors.has(cursor)) break;
      cursors.add(cursor);
    }
    throw new BadGatewayException('Cloudflare did not return a complete registration list. Refresh the impact review.');
  }

  private async verifyDeviceRevocation(client: Client, id: string, reviewed: DeviceActionPreview['registrations']) {
    const [device, current] = await Promise.all([this.device(client, id), this.readDeviceActionRegistrations(client, id)]);
    const revoked = new Set(current.filter(registration => registration.status === 'revoked').map(registration => registration.id));
    return device.active_registrations === current.filter(registration => registration.status === 'active').length &&
      !current.some(isActiveWarp) && reviewed.every(registration => revoked.has(registration.id));
  }

  private async verifyDeviceDeletion(client: Client, id: string) {
    try {
      const device = await this.device(client, id, true);
      if (!device.deleted_at || !Number.isFinite(Date.parse(device.deleted_at)) || device.active_registrations !== 0) return false;
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
    }
    try {
      const registrations = await this.readDeviceActionRegistrations(client, id);
      return registrations.every(registration => registration.status === 'deleted');
    } catch (error) {
      if (error instanceof NotFoundException) return true;
      throw error;
    }
  }

  private async assignment(client: Client, id: string, input?: DeviceAssignmentRequest) {
    if ((input?.type !== 'warp' && input?.type !== 'browser_extension') ||
        (input.profileId !== null && (typeof input.profileId !== 'string' || !uuid.test(input.profileId)))) {
      throw new BadRequestException('Choose a client type and a custom profile or clear the assignment.');
    }
    const { type } = input;
    const tag = deviceProfileTags[type];
    const profileId = input.profileId?.toLowerCase() ?? null;
    const device = await this.device(client, id);
    const tagBefore = tagValue(this.tags(device), tag);
    const result: DeviceAssignmentPreview = {
      type, profileId, tag, higherPriority: [], confirmation: '', observedProfile: device.last_seen_registration?.policy ?? undefined,
    };
    if (profileId) {
      const [profile, profiles, registrations] = await Promise.all([
        this.profile(client, profileId),
        deviceRequest('load device profile precedence', () => client.list(type)),
        deviceRequest('verify active registrations for this client type', () => client.activeRegistrations(id, type)),
      ]);
      if (!Array.isArray(registrations.result) || !registrations.result.some(registration => registration.device?.id?.toLowerCase() === id &&
          registration.registration_type === type && !registration.revoked_at && !registration.deleted_at)) {
        throw new ConflictException('The device needs an active registration for the selected client type.');
      }
      if (profile.default || profile.enabled !== true || (profile.profile_type ?? 'warp') !== type || !Number.isFinite(profile.precedence)) {
        throw new ConflictException('Choose an enabled custom profile with a valid precedence for this client type.');
      }
      if (!Array.isArray(profiles.result) || !profiles.result.some(candidate => candidate.policy_id?.toLowerCase() === profileId)) {
        throw new BadGatewayException('Cloudflare did not return the selected profile in the precedence list.');
      }
      const higherPriority = profiles.result.filter(candidate => candidate.policy_id?.toLowerCase() !== profileId && !candidate.default && candidate.enabled === true);
      if (higherPriority.some(candidate => !candidate.policy_id || !candidate.name || !Number.isFinite(candidate.precedence))) {
        throw new BadGatewayException('Cloudflare returned incomplete profile precedence.');
      }
      result.higherPriority = higherPriority
        .filter(candidate => candidate.precedence! <= profile.precedence!)
        .map(candidate => ({ id: candidate.policy_id!, name: candidate.name!, precedence: candidate.precedence! }))
        .sort((a, b) => a.precedence - b.precedence || a.id.localeCompare(b.id));
      result.profileName = profile.name ?? profileId;
      result.precedence = profile.precedence;
      result.previousMatch = profile.match?.trim() || undefined;
      if (!result.previousMatch) throw new ConflictException('This profile has no targeting expression. Add a targeting rule in Device Profiles before assigning individual devices.');
      const clause = `device.tags["${tag}"] == "${profileId}"`;
      const hasCondition = result.previousMatch === clause || result.previousMatch.endsWith(`) or (${clause})`);
      result.proposedMatch = hasCondition ? result.previousMatch : `(${result.previousMatch}) or (${clause})`;
      if (result.proposedMatch.length > 10_000) throw new ConflictException('Adding the tag condition would exceed Cloudflare’s profile expression limit.');
      if (!hasCondition) await this.verifyTagScope(client, id, tag, profileId);
    }
    result.confirmation = assignmentHash(client.accountId, id, result, tagBefore);
    return result;
  }

  private async verifyTagScope(client: Client, id: string, tag: string, value: string) {
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const response = await deviceRequest('check other devices with the profile tag', () => client.taggedDevices(`${tag}:${value}`, cursor));
      if (!Array.isArray(response.result) ||
          response.result.some(device => !device.id || tagValue(this.tags(device), tag) !== value)) break;
      if (response.result.some(device => device.id.toLowerCase() !== id && !device.deleted_at)) {
        throw new ConflictException('Another device already carries this profile tag. Review its tags before expanding the profile condition.');
      }
      cursor = response.result_info?.cursor || undefined;
      if (!cursor) return;
      if (cursors.has(cursor)) break;
      cursors.add(cursor);
    } while (cursors.size < 20);
    throw new BadGatewayException('Cloudflare returned incomplete device tag results.');
  }

  private async revocation(client: Client, id: string, registrationId: string): Promise<DeviceRevocationPreview> {
    const [device, { result }] = await Promise.all([
      this.device(client, id), deviceRequest('read the WARP registration', () => client.registration(registrationId)),
    ]);
    if (result?.id?.toLowerCase() !== registrationId || result.device?.id?.toLowerCase() !== id) {
      throw new NotFoundException('This registration does not belong to the selected device.');
    }
    if (result.registration_type !== 'warp' || result.deleted_at) throw new ConflictException('Cloudflare supports revoking existing WARP registrations.');
    const user = result.user && { id: result.user.id, email: result.user.email, name: result.user.name };
    return {
      deviceName: device.name || id, registrationId, user, revokedAt: result.revoked_at || undefined,
      confirmation: deviceRevision([client.accountId, id, registrationId, device.name, user, result.created_at]),
    };
  }

  private async profile(client: Client, id: string): Promise<CloudflareDeviceSettingsProfile> {
    const { result } = await deviceRequest('read the selected device profile', () => client.get(id));
    if (result?.policy_id?.toLowerCase() !== id) throw new BadGatewayException('Cloudflare did not return the selected profile.');
    return result;
  }

  private async device(client: Client, id: string, includeDeleted = false) {
    const { result } = await deviceRequest('read the selected device', () => client.physicalDevice(id));
    if (result?.id?.toLowerCase() !== id) throw new BadGatewayException('Cloudflare did not return the selected device.');
    if (result.deleted_at && !includeDeleted) throw new NotFoundException('This device is unavailable in the configured Cloudflare account.');
    return result;
  }

  private tags(device: CloudflareDevice) {
    const tags = device.tags ?? {};
    if (!isTagMap(tags)) throw new BadGatewayException('Cloudflare returned invalid device tags.');
    return tags;
  }

  private async writeTags(client: Client, id: string, previous: Record<string, string>, next: Record<string, string>) {
    if (deviceRevision(previous) === deviceRevision(next)) return { tags: previous };
    await this.verifyAccount(client);
    await deviceRequest('save device tags', () => client.updateTags(id, next));
    const live = this.tags(await this.device(client, id));
    if (deviceRevision(live) !== deviceRevision(next)) throw new BadGatewayException('CloudGate could not verify the saved device tags. Refresh the device before retrying.');
    return { tags: live };
  }

  private async client() {
    try { return await this.cloudflare.createDeviceProfileClient(); }
    catch (error) { throw new BadGatewayException('CloudGate could not connect using the configured Cloudflare account.', { cause: error }); }
  }

  private async verifyAccount(client: Client) {
    if (await this.cloudflare.getConfiguredAccountId() !== client.accountId) {
      throw new ConflictException('The configured Cloudflare account changed. Reload the device before trying again.');
    }
  }

  private async mutate<T>(id: string, action: (client: Client) => Promise<T>, profile?: string) {
    const client = await this.client();
    const keys = [`${client.accountId}/devices/${id}`];
    if (profile) keys.push(`${client.accountId}/profiles/${profile}`);
    if (keys.some(key => this.busy.has(key))) throw new ConflictException('Another change is in progress for this device or profile.');
    keys.forEach(key => this.busy.add(key));
    try { return await action(client); }
    finally { keys.forEach(key => this.busy.delete(key)); }
  }
}

function deviceAction(action: string): DeviceAction {
  if (action !== 'revoke' && action !== 'delete') throw new BadRequestException('Choose revoke or delete for this device.');
  return action;
}

function isActiveWarp(registration: DeviceActionPreview['registrations'][number]) {
  return registration.registration_type === 'warp' && registration.status === 'active';
}

function tagValue(tags: Record<string, string>, key: string) {
  return Object.hasOwn(tags, key) ? tags[key] : undefined;
}

function isTagMap(value: unknown): value is Record<string, string> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([key, tag]) => key.length > 0 && key.length <= 128 && validTagText(key) && typeof tag === 'string' && validTagText(tag));
}

function validTagText(value: string) {
  return value.length <= 256 && [...value].every(char => char >= ' ' && char.charCodeAt(0) !== 127);
}

function validTagKey(value: string) {
  return tagKeyPattern.test(value) && validTagText(value);
}

function assignmentHash(account: string, id: string, { type, profileId, profileName, precedence, previousMatch, proposedMatch, higherPriority }: DeviceAssignmentPreview, tagBefore?: string) {
  return deviceRevision([account, id, type, profileId, profileName, precedence, previousMatch, proposedMatch, higherPriority, tagBefore]);
}

export function requireConfirmation(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f\d]{64}$/.test(value)) throw new BadRequestException('Review and confirm the current Cloudflare changes.');
}
