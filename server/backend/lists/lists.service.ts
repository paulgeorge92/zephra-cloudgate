import { BadGatewayException, BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import { ReferenceDeletionService } from '../cloudflare/reference-deletion.service';
import { checkReusableListEntry, reusableListEntryKey, reusableListTypes } from '../shared/reusable-list-entry';
import type {
  ConfirmResourceDeletion, CreateReusableList, ReusableList, ReusableListChange, ReusableListChangePreview,
  ReusableListEntryInput, ReusableListMetadata, ReusableListType,
} from '../shared/types';

type GatewayListClient = Awaited<ReturnType<CloudflareService['createGatewayListClient']>>;

@Injectable()
export class ListsService {
  private readonly writes = new Map<string, Promise<unknown>>();

  constructor(private readonly cloudflare: CloudflareService, private readonly deletion: ReferenceDeletionService) {}

  async findAll() {
    return this.cloudflare.getGatewayLists();
  }

  async findOne(id: string) {
    return this.readList(await this.client(id), id);
  }

  async create(input: unknown) {
    const { type, items, name, description } = readObject(input, ['type', 'items', 'name', 'description']);
    if (!reusableListTypes.includes(type as ReusableListType)) throw new BadRequestException('Select a supported Gateway list type.');
    const metadata = listMetadata({ name, description }, true);
    const entries = validateEntries(type as ReusableListType, items, new Set());
    const payload: CreateReusableList = { ...metadata, name: metadata.name!, type: type as ReusableListType, items: entries };
    const response = await this.cloudflare.createGatewayList(payload).catch(listWriteError);
    if (!response.success || !response.result?.id || response.result.type !== payload.type) {
      throw new BadGatewayException('Cloudflare did not confirm the new list. Refresh Reusable Lists before retrying.');
    }
    return response.result;
  }

  async previewUpdate(id: string, input: unknown): Promise<ReusableListChangePreview> {
    const body = readObject(input, ['append', 'remove']);
    const plan = await this.entryPlan(await this.client(id), id, body);
    return plan.preview;
  }

  async update(id: string, input: unknown) {
    const { confirmation, acknowledgeReferences, ...change } = readObject(input, ['append', 'remove', 'confirmation', 'acknowledgeReferences']);
    if (typeof confirmation !== 'string' || !/^[a-f0-9]{64}$/.test(confirmation) ||
        (acknowledgeReferences !== undefined && acknowledgeReferences !== true)) {
      throw new BadRequestException('Review the current list change before confirming it.');
    }
    return this.withListWrite(id, async () => {
      const client = await this.client(id);
      const plan = await this.entryPlan(client, id, change);
      if (plan.preview.confirmation !== confirmation) {
        throw new ConflictException('The list, its dependencies, or the Cloudflare account changed. Review the change again.');
      }
      if (plan.preview.references.length && acknowledgeReferences !== true) {
        throw new ConflictException('Confirm the impact on linked policies and resources before saving.');
      }
      if (plan.snapshot !== snapshotKey(await this.readList(client, id))) {
        throw new ConflictException('The list changed while CloudGate checked its dependencies. Review the change again.');
      }
      if (client.accountId !== await this.cloudflare.getConfiguredAccountId()) {
        throw new ConflictException('The Cloudflare account changed. Refresh the list before changing entries.');
      }
      const response = await client.patch(id, plan.change).catch(listWriteError);
      if (!response.success || (response.result?.id && response.result.id !== id)) throw listReadbackError();

      // Only retry reads when Cloudflare has accepted the write and its item inventory may still be updating.
      for (const delay of [0, 150, 400]) {
        if (delay) await wait(delay);
        const saved = await this.readList(client, id).catch(() => undefined);
        if (!saved || saved.type !== plan.type) continue;
        const counts = valueCounts(saved.type, saved.items.map(item => item.value));
        if ([...plan.expectedCounts].every(([key, count]) => (counts.get(key) ?? 0) === count)) return saved;
      }
      throw listReadbackError();
    });
  }

  async updateDetails(id: string, input: unknown) {
    const metadata = listMetadata(readObject(input, ['name', 'description']), false);
    return this.withListWrite(id, async () => {
      const client = await this.client(id);
      const response = await client.metadata(id, metadata).catch(listWriteError);
      if (!response.success || response.result?.id !== id) throw listReadbackError();
      return this.readList(client, id).catch(() => { throw listReadbackError(); });
    });
  }

  deletionPreview(id: string) { return this.deletion.preview('list', id); }

  delete(id: string, confirmation: ConfirmResourceDeletion) {
    return this.withListWrite(id, () => this.deletion.delete('list', id, confirmation));
  }

  private async entryPlan(client: GatewayListClient, id: string, body: Record<string, unknown>) {
    const list = await this.readList(client, id);
    const savedValues = new Set(list.items.map(item => item.value));
    const removable = body.remove === undefined ? [] : body.remove;
    if (!Array.isArray(removable) || removable.some(value => typeof value !== 'string' || !value.trim())) {
      throw new BadRequestException('Select the saved entries to remove.');
    }
    const remove = [...new Set<string>(removable)];
    if (remove.length !== removable.length || remove.some(value => !savedValues.has(value))) {
      throw new ConflictException('A selected entry is missing or repeated. Refresh the list before trying again.');
    }
    const key = (value: string) => reusableListEntryKey(list.type, value);
    const append = validateEntries(list.type, body.append, new Set([...savedValues].map(key)));
    if (!append.length && !remove.length) throw new BadRequestException('Add or remove at least one list entry.');

    const impact = await this.deletion.preview('list', id, client.accountId).catch(error => {
      if (error instanceof NotFoundException || error instanceof ConflictException) throw error;
      throw new BadGatewayException('CloudGate could not verify the list dependencies. No list change was sent.', { cause: error });
    });
    if (impact.blocker) throw new ConflictException(impact.blocker);

    const change: ReusableListChange = { ...(append.length && { append }), ...(remove.length && { remove }) };
    const snapshot = snapshotKey(list);
    const references = impact.references.map(item => JSON.stringify([item.type, item.id, item.name, item.application, item.zoneId, item.zoneName, item.via])).sort();
    const confirmation = createHash('sha256').update(JSON.stringify([
      client.accountId, snapshot, references, change,
    ])).digest('hex');
    const removedValues = new Set(remove);
    const projected = valueCounts(list.type, [...list.items.filter(item => !removedValues.has(item.value)).map(item => item.value),
      ...append.map(item => item.value)]);
    const expectedCounts = new Map([...remove, ...append.map(item => item.value)].map(value => [key(value), projected.get(key(value)) ?? 0]));
    return {
      type: list.type,
      snapshot,
      change,
      expectedCounts,
      preview: { confirmation, references: impact.references, remainingCount: list.items.length + append.length - remove.length },
    };
  }

  private async client(id: string) {
    if (!/^[\w-]{1,64}$/.test(id)) throw new BadRequestException('Choose a valid Cloudflare list.');
    return this.cloudflare.createGatewayListClient().catch((error) => { throw new BadGatewayException('CloudGate could not load the configured Cloudflare account.', { cause: error }); });
  }

  private async readList(client: GatewayListClient, id: string) {
    try {
      const list = await client.snapshot(id);
      if (list.id !== id || !Array.isArray(list.items) || list.items.some(item => typeof item?.value !== 'string')) {
        throw new Error('Invalid list snapshot');
      }
      return { ...list, items: list.items };
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      if (error instanceof CloudflareRequestError && error.status === 404) throw new NotFoundException('The Cloudflare list no longer exists.');
      throw new BadGatewayException('Cloudflare did not return the complete list. Refresh the list before trying again.', { cause: error });
    }
  }

  private async withListWrite<T>(id: string, operation: () => Promise<T>) {
    const pending = (this.writes.get(id) ?? Promise.resolve()).catch(() => undefined).then(operation);
    this.writes.set(id, pending);
    try { return await pending; }
    finally { if (this.writes.get(id) === pending) this.writes.delete(id); }
  }
}

function snapshotKey(list: ReusableList & { items: NonNullable<ReusableList['items']> }) {
  const items = list.items.map(item => JSON.stringify([item.value, item.description, item.created_at])).sort();
  return JSON.stringify([list.id, list.name, list.type, list.description, list.updated_at, items]);
}

function valueCounts(type: ReusableListType, values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = reusableListEntryKey(type, value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function readObject(input: unknown, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new BadRequestException('The list request contains unsupported fields.');
  }
  return input as Record<string, unknown>;
}

function listMetadata({ name, description }: Record<string, unknown>, requireName: boolean): Partial<ReusableListMetadata> {
  if ((requireName || name !== undefined) && (typeof name !== 'string' || !name.trim())) throw new BadRequestException('Enter a Gateway list name.');
  if (description !== undefined && typeof description !== 'string') throw new BadRequestException('Enter a valid list description.');
  if (name === undefined && description === undefined) throw new BadRequestException('Enter a name or description to update.');
  return { ...(typeof name === 'string' && { name: name.trim() }), ...(typeof description === 'string' && { description: description.trim() }) };
}

function validateEntries(type: ReusableListType, input: unknown, keys: Set<string>): ReusableListEntryInput[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new BadRequestException('Provide the list entries as an array.');
  return input.map((entry, index) => {
    const { value, description } = readObject(entry, ['value', 'description']);
    const checked = checkReusableListEntry(type, value);
    if ('error' in checked) throw new BadRequestException(`Entry ${index + 1}. ${checked.error}`);
    if (description !== undefined && typeof description !== 'string') throw new BadRequestException(`Entry ${index + 1} has an invalid description.`);
    if (keys.has(checked.key)) throw new ConflictException(`Entry ${index + 1} duplicates a list value.`);
    keys.add(checked.key);
    return { value: checked.value, ...(typeof description === 'string' && { description: description.trim() }) };
  });
}

function listWriteError(error: unknown): never {
  if (error instanceof CloudflareRequestError) {
    if (error.status === 400 || error.status === 422) throw new BadRequestException(error.detail || 'Cloudflare rejected the list values.');
    if (error.status === 409) throw new ConflictException(error.detail || 'Cloudflare reported a list conflict. Review the change again.');
    if (error.detail) throw new BadGatewayException(error.detail);
  }
  throw new BadGatewayException('Cloudflare could not confirm the list change. Refresh the list before retrying.');
}

function listReadbackError() {
  return new BadGatewayException('Cloudflare did not return the expected list contents. Refresh the list before retrying.');
}
