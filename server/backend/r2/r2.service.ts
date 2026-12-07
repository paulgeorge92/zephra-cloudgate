import { BadGatewayException, BadRequestException, ConflictException, HttpException, Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import type { Readable } from 'node:stream';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import type { CloudflareR2Object, CloudflareResponse } from '../cloudflare/cloudflare.types';
import { isR2FolderMarker, R2_BINARY_CONTENT_TYPE, r2ObjectName, validR2FolderName } from '../shared/r2-objects';
import type { R2Object } from '../shared/types';

type R2Access = Awaited<ReturnType<CloudflareService['r2Objects']>>;

export function objectContentType(value: unknown) {
  return typeof value === 'string' && value.length <= 256 && /^[\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]+(?:;[\x20-\x7E]*)?$/.test(value)
    ? value : R2_BINARY_CONTENT_TYPE;
}

function present(object: CloudflareR2Object): R2Object {
  return {
    key: object.key, name: r2ObjectName(object.key, isR2FolderMarker(object.key, object.size)),
    size: object.size, last_modified: object.last_modified ?? '', contentType: objectContentType(object.http_metadata?.contentType),
    custom_metadata: object.custom_metadata,
  };
}

function validateObjectKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || !key.length || Buffer.byteLength(key, 'utf8') > 1024 || Buffer.from(key, 'utf8').toString('utf8') !== key ||
      Array.from(key).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
      key.split('/').some(segment => segment === '.' || segment === '..')) {
    throw new BadRequestException('Choose a valid object name and path up to 1,024 UTF-8 bytes. Dot-only path segments are unsupported.');
  }
}

function verifiedPage(response: CloudflareResponse<CloudflareR2Object[]>, prefix?: string) {
  if (!response.success || !Array.isArray(response.result) || response.result.some(object => !object ||
      typeof object.key !== 'string' || !object.key || !Number.isSafeInteger(object.size) || object.size < 0 ||
      (prefix !== undefined && !object.key.startsWith(prefix)))) {
    throw new BadGatewayException('Cloudflare returned an incomplete R2 object list.');
  }
  return response.result;
}

async function* objectPages(access: R2Access, prefix?: string, perPage = 1000) {
  let cursor: string | undefined;
  const visited = new Set<string>();
  for (let index = 0; index < 1000; index++) {
    const response = await access.page(perPage, prefix, cursor);
    const objects = verifiedPage(response, prefix);
    const info = response.result_info;
    const next = info?.is_truncated === false ? undefined : info?.cursor;
    if ((info?.is_truncated && !next) || (next && (typeof next !== 'string' || visited.has(next)))) break;
    yield objects;
    if (!next) return;
    cursor = next;
    visited.add(next);
  }
  throw new BadGatewayException('Cloudflare did not finish listing R2 objects.');
}

async function firstObject(access: R2Access, prefix: string) {
  for await (const page of objectPages(access, prefix, 1)) {
    if (page.length) return page[0];
  }
}

@Injectable()
export class R2Service {
  private readonly mutations = new Map<string, Promise<void>>();

  constructor(private readonly cloudflare: CloudflareService) {}

  async findAll() {
    return this.cloudflare.getBuckets();
  }

  async findOne(bucket: string) {
    return this.cloudflare.getBucket(bucket);
  }

  async createBucket(bucket: string) {
    return this.cloudflare.createBucket(bucket);
  }

  async deleteBucket(bucket: string) {
    return this.cloudflare.deleteBucket(bucket);
  }

  async getBucketDomains(bucket: string) {
    const customDomains = await this.cloudflare.getBucketCustomDomains(bucket);
    const devDomain = await this.cloudflare.getBucketDevDomain(bucket);
    if (customDomains.result && customDomains.result.length > 0) {
      return { ...customDomains.result[0], isDevURL: false, success: customDomains.success, errors: customDomains.errors, messages: customDomains.messages };
    } else if (devDomain.result && devDomain.result.enabled) {
      return { ...devDomain.result, isDevURL: true, success: devDomain.success, errors: devDomain.errors, messages: devDomain.messages };
    } else {
      return { domain: null, isDevURL: false, success: true, errors: [], messages: [] };
    }
  }

  async getBucketObjects(bucket: string) {
    return this.withObjects(bucket, 'list bucket objects', async access => {
      const objects = new Map<string, R2Object>();
      for await (const page of objectPages(access)) {
        for (const object of page) objects.set(object.key, present(object));
      }
      return Array.from(objects.values());
    });
  }

  async createFolder(bucket: string, key: unknown) {
    validateObjectKey(key);
    if (!key.endsWith('/') || !validR2FolderName(key.slice(0, -1).split('/').at(-1) ?? '')) {
      throw new BadRequestException('Enter a folder name without slashes.');
    }
    return this.createObject(bucket, key, Buffer.alloc(0), 0, R2_BINARY_CONTENT_TYPE, AbortSignal.timeout(120_000));
  }

  async uploadObject(bucket: string, key: string, body: Readable, length: number, contentType: string, signal: AbortSignal) {
    validateObjectKey(key);
    if (key.endsWith('/')) throw new BadRequestException('Use Add folder to create a folder.');
    return this.createObject(bucket, key, length === 0 ? Buffer.alloc(0) : body, length, contentType, signal);
  }

  private createObject(bucket: string, key: string, body: Readable | Buffer, length: number, contentType: string, signal: AbortSignal) {
    return this.mutate(bucket, 'upload the item', async access => {
      if (signal.aborted) throw new BadRequestException('The upload connection closed.');
      const name = key.endsWith('/') ? key.slice(0, -1) : key;
      const [sibling, descendant] = await Promise.all([firstObject(access, name), firstObject(access, name + '/')]);
      if (sibling?.key === name || descendant) throw new ConflictException('A file or folder already uses this name.');
      // A file at an ancestor key would have the same displayed name as an implicit folder.
      for (let slash = name.indexOf('/'); slash !== -1; slash = name.indexOf('/', slash + 1)) {
        if (slash === 0 || name[slash - 1] === '/') continue;
        const ancestor = name.slice(0, slash);
        if ((await firstObject(access, ancestor))?.key === ancestor) {
          throw new ConflictException(`A file already uses the folder path "${ancestor}".`);
        }
      }
      if (signal.aborted) throw new BadRequestException('The upload connection closed.');
      const response = await access.upload(key, body, length, contentType, signal);
      const object = response?.result;
      const size = typeof object?.size === 'string' && /^\d+$/.test(object.size) ? Number(object.size) : object?.size;
      if (response?.success) {
        if (object && object.key === key && size === length) return present({
          ...object, size, last_modified: object.uploaded ?? object.last_modified ?? '',
          http_metadata: { ...object.http_metadata, contentType: object.http_metadata?.contentType ?? contentType },
        });
        // Cloudflare can omit key or size from its upload acknowledgement.
        if (!object?.key || size === undefined) {
          const saved = await firstObject(access, key);
          if (saved?.key === key && saved.size === length) return present(saved);
        }
      }
      throw new BadGatewayException('Cloudflare could not verify the saved R2 item. Refresh the folder before retrying.');
    });
  }

  async deleteR2Object(bucket: string, key: string) {
    validateObjectKey(key);
    return this.mutate(bucket, 'delete the item', async access => {
      if (key.endsWith('/')) {
        let target: CloudflareR2Object | undefined;
        for await (const page of objectPages(access, key, 2)) {
          if (!page.length) continue;
          if (!target) target = page.find(object => object.key === key);
          if (!target || !isR2FolderMarker(key, target.size)) break;
          if (page.some(object => object.key !== key)) throw new ConflictException('Empty the folder before deleting it.');
        }
        if (!target) throw new NotFoundException('The R2 item no longer exists.');
      }
      const response = await access.remove(key);
      if (!response.success) throw new BadGatewayException('Cloudflare could not delete the R2 item.');
    });
  }

  async getR2Object(bucket: string, key: string) {
    validateObjectKey(key);
    return this.withObjects(bucket, 'download the object', access => access.download(key));
  }

  private async mutate<T>(bucket: string, action: string, work: (access: R2Access) => Promise<T>) {
    const operation = (this.mutations.get(bucket) ?? Promise.resolve()).then(() => this.withObjects(bucket, action, work));
    const settled = operation.then(() => {}, () => {});
    this.mutations.set(bucket, settled);
    try {
      return await operation;
    } finally {
      if (this.mutations.get(bucket) === settled) this.mutations.delete(bucket);
    }
  }

  private async withObjects<T>(bucket: string, action: string, work: (access: R2Access) => Promise<T>) {
    if (!/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(bucket)) throw new BadRequestException('Choose a valid R2 bucket name.');
    try {
      return await work(await this.cloudflare.r2Objects(bucket));
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (error instanceof CloudflareRequestError) {
        if (error.status === 404) throw new NotFoundException('The R2 bucket or object no longer exists.');
        if (error.status === 413) throw new PayloadTooLargeException('Cloudflare rejected the item because it exceeds the upload limit.');
        if (error.detail) throw new BadGatewayException(`Could not ${action}. Cloudflare reported: ${error.detail}`);
      }
      throw new BadGatewayException(`Could not ${action} in Cloudflare.`);
    }
  }
}
