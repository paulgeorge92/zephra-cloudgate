import { BadGatewayException, BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { ReferenceDeletionService } from '../cloudflare/reference-deletion.service';
import type { CloudflareDevicePostureRule } from '../cloudflare/cloudflare.types';
import type { DevicePostureChanges, DevicePostureDraft, DevicePostureReview } from '../shared/types';
import { deviceRequest, deviceRevision, requireConfirmation } from './device-control.service';

type Client = Awaited<ReturnType<CloudflareService['createDevicePostureClient']>>;
const platforms = new Set(['windows', 'mac', 'linux', 'android', 'ios', 'chromeos']);
const editableText = ['name', 'description', 'schedule', 'expiration'] as const;
const settingLabels = { name: 'Name', description: 'Description', schedule: 'Check interval', expiration: 'Result expiration' };
const durationUnits: Record<string, bigint> = {
  h: 3_600_000_000_000n, m: 60_000_000_000n, s: 1_000_000_000n,
  ms: 1_000_000n, us: 1_000n, 'µs': 1_000n, 'μs': 1_000n, ns: 1n,
};

@Injectable()
export class DevicePostureService {
  private readonly busy = new Set<string>();

  constructor(private readonly cloudflare: CloudflareService, private readonly references: ReferenceDeletionService) {}

  async get(id: string): Promise<DevicePostureDraft> {
    const client = await this.client();
    const rule = await this.rule(client, id);
    return { rule, revision: deviceRevision([client.accountId, rule]) };
  }

  async preview(id: string, revision?: string, changes?: DevicePostureChanges): Promise<DevicePostureReview> {
    return this.review(await this.client(), id, revision, changes);
  }

  async update(id: string, revision?: string, changes?: DevicePostureChanges, confirmation?: string) {
    requireConfirmation(confirmation);
    const client = await this.client();
    const key = `${client.accountId}/${id}`;
    if (this.busy.has(key)) throw new ConflictException('Another edit is in progress for this posture check.');
    this.busy.add(key);
    try {
      const review = await this.review(client, id, revision, changes);
      if (review.confirmation !== confirmation || await this.cloudflare.getConfiguredAccountId() !== client.accountId) {
        throw new ConflictException('Policy references or the Cloudflare account changed. Review the impact again.');
      }
      const latest = await this.rule(client, id);
      if (deviceRevision([client.accountId, latest]) !== revision) {
        throw new ConflictException('The posture check changed in Cloudflare. Reload before editing.');
      }
      const update = writablePosture(review.rule);
      await deviceRequest('save the posture check', () => client.update(id, update));
      const saved = await this.verifySave(client, id, latest, review.rule);
      return { rule: saved, revision: deviceRevision([client.accountId, saved]) };
    } finally {
      this.busy.delete(key);
    }
  }

  private async verifySave(client: Client, id: string, previous: CloudflareDevicePostureRule, expected: CloudflareDevicePostureRule) {
    const checks = changedPostureSettings(previous, expected);
    let unavailable: string[] = [];
    for (const backoff of [0, 200, 500]) {
      if (backoff) await delay(backoff);
      const saved = await this.rule(client, id);
      unavailable = checks.filter(check => !check.matches(saved)).map(check => check.label);
      if (saved.type !== expected.type) unavailable.unshift('Check type');
      if (!unavailable.length) return saved;
    }
    throw new BadGatewayException(`Cloudflare accepted the update, but its latest response differs for ${unavailable.join(', ')}. Reload the check before retrying.`);
  }

  private async review(client: Client, id: string, revision?: string, changes?: DevicePostureChanges): Promise<DevicePostureReview> {
    const rule = await this.rule(client, id);
    if (revision !== deviceRevision([client.accountId, rule])) {
      throw new ConflictException('The posture check changed in Cloudflare. Reload before editing.');
    }
    const proposed = mergePosture(rule, changes);
    const references = await this.references.postureReferences(rule, client.accountId);
    return { rule: proposed, references, confirmation: deviceRevision([revision, writablePosture(proposed), references]) };
  }

  private async rule(client: Client, id: string) {
    const { result } = await deviceRequest('read the posture check', () => client.get(id));
    if (result?.id?.toLowerCase() !== id || typeof result.name !== 'string' || typeof result.type !== 'string' || !result.type ||
        editableText.some(key => result[key] != null && typeof result[key] !== 'string') ||
        (result.input != null && !isRecord(result.input)) ||
        (result.match != null && (!Array.isArray(result.match) || result.match.some(match => !isRecord(match) ||
          (match.platform != null && typeof match.platform !== 'string'))))) {
      throw new BadGatewayException('Cloudflare returned an incomplete posture check.');
    }
    return { ...result, match: result.match ?? undefined, input: result.input ?? undefined };
  }

  private async client() {
    try { return await this.cloudflare.createDevicePostureClient(); }
    catch (error) { throw new BadGatewayException('CloudGate could not connect using the configured Cloudflare account.', { cause: error }); }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function mergePosture(rule: CloudflareDevicePostureRule, changes?: DevicePostureChanges): CloudflareDevicePostureRule {
  if (!isRecord(changes)) throw new BadRequestException('Provide the edited posture check fields.');
  const next = { ...rule };
  for (const key of editableText) {
    const value = changes[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 4000 || (key === 'name' && !value.trim())) {
      throw new BadRequestException('Provide a name and valid text values for this posture check.');
    }
    next[key] = value.trim();
  }
  if (changes.match !== undefined) {
    if (!Array.isArray(changes.match) || changes.match.length > platforms.size ||
        changes.match.some(match => !isRecord(match) || typeof match.platform !== 'string' || !platforms.has(match.platform)) ||
        new Set(changes.match.map(match => match.platform)).size !== changes.match.length) {
      throw new BadRequestException('Choose distinct supported operating systems for this posture check.');
    }
    next.match = changes.match.map(({ platform }) => rule.match?.find(match => match.platform === platform) ?? { platform });
  }
  if (changes.input !== undefined) {
    if (!isRecord(changes.input) || JSON.stringify(changes.input).length > 32_000 ||
        Object.keys(changes.input).some(key => ['__proto__', 'constructor', 'prototype'].includes(key))) {
      throw new BadRequestException('Enter valid input for the current posture check type.');
    }
    next.input = { ...rule.input, ...changes.input };
  }
  if (changes.removeInput !== undefined) {
    if (!Array.isArray(changes.removeInput) || changes.removeInput.length > 100 ||
        changes.removeInput.some(key => typeof key !== 'string' || !Object.hasOwn(rule.input ?? {}, key) || Object.hasOwn(changes.input ?? {}, key))) {
      throw new BadRequestException('Choose existing posture input fields to clear.');
    }
    const removed = new Set(changes.removeInput);
    next.input = Object.fromEntries(Object.entries(next.input ?? {}).filter(([key]) => !removed.has(key)));
  }
  if (!changedPostureSettings(rule, next).length) {
    throw new BadRequestException('Change at least one posture check setting.');
  }
  return next;
}

function writablePosture({ name, description, type, schedule, expiration, match, input }: CloudflareDevicePostureRule) {
  return { name, type, description, schedule, expiration, match, input };
}

function changedPostureSettings(previous: CloudflareDevicePostureRule, expected: CloudflareDevicePostureRule) {
  const fields: { label: string; matches: (rule: CloudflareDevicePostureRule) => boolean }[] = [];
  function compare(label: string, valueOf: (rule: CloudflareDevicePostureRule) => unknown) {
    const desired = deviceRevision([valueOf(expected)]);
    const matches = (rule: CloudflareDevicePostureRule) => deviceRevision([valueOf(rule)]) === desired;
    if (!matches(previous)) fields.push({ label, matches });
  }
  for (const key of editableText) {
    compare(settingLabels[key], rule => {
      if (key === 'schedule') return normalizedDuration(rule.schedule?.trim() || '5m');
      if (key === 'expiration') return normalizedDuration(rule.expiration?.trim() || '');
      return rule[key] ?? '';
    });
  }
  compare('Operating systems', rule => {
    const targets = (rule.match ?? []).map(target => target.platform ?? '');
    return targets.some(Boolean) ? [...new Set(targets)].sort() : [];
  });
  for (const key of new Set([...Object.keys(previous.input ?? {}), ...Object.keys(expected.input ?? {})])) {
    compare(`Check condition (${key})`, rule => rule.input && Object.hasOwn(rule.input, key) ? rule.input[key] : undefined);
  }
  return fields;
}

function normalizedDuration(value: string) {
  const parts = [...value.matchAll(/(\d+)(?:\.(\d+))?(ms|us|µs|μs|ns|h|m|s)/g)];
  if (!parts.length || parts.map(([part]) => part).join('') !== value) return value;
  const nanoseconds = parts.reduce((sum, [, whole, fraction = '', unit]) => {
    const scale = durationUnits[unit];
    return sum + BigInt(whole) * scale + (fraction ? BigInt(fraction) * scale / (10n ** BigInt(fraction.length)) : 0n);
  }, 0n);
  return `${nanoseconds}ns`;
}
