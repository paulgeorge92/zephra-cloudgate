import {
  BadGatewayException, BadRequestException, ConflictException, Injectable, NotFoundException,
  OnModuleDestroy, OnModuleInit, PayloadTooLargeException, ServiceUnavailableException,
} from '@nestjs/common';
import { AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, S3Client, UploadPartCommand } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { R2_MAX_UPLOAD_BYTES, R2_MULTIPART_MAX_BYTES, R2_MULTIPART_PART_BYTES, r2ObjectName } from '../shared/r2-objects';
import type { R2MultipartStart, R2Object } from '../shared/types';
import { logServerError, runWithJob } from '../shared/server-logging';
import { objectContentType, R2Service } from './r2.service';

const lifetime = 30 * 60_000;
const requestTimeout = 120_000;
const maxOpenUploads = 8;

type Upload = {
  id: string;
  owner: string;
  accountId: string;
  params: { Bucket: string; Key: string; UploadId: string };
  size: number;
  contentType: string;
  client: S3Client;
  parts: Map<number, string>;
  controller: AbortController;
  expiresAt: number;
  active?: Promise<unknown>;
  cleanup?: Promise<void>;
};

@Injectable()
export class R2MultipartService implements OnModuleInit, OnModuleDestroy {
  private readonly uploads = new Map<string, Upload>();
  private starting = 0;
  private timer?: NodeJS.Timeout;

  constructor(private readonly r2: R2Service) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      for (const upload of this.uploads.values()) {
        if (!upload.active && (upload.expiresAt <= Date.now() || upload.controller.signal.aborted)) {
          void runWithJob('R2 upload cleanup', () => this.discard(upload).catch(error => {
            logServerError('R2MultipartService.discard', error, { provider: 'Cloudflare R2', stage: 'expire upload' });
          }), upload.id);
        }
      }
    }, 60_000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await Promise.all(Array.from(this.uploads.values(), upload => runWithJob('R2 shutdown cleanup', () => this.discard(upload).catch(error => {
      logServerError('R2MultipartService.onModuleDestroy', error, { provider: 'Cloudflare R2' });
    }), upload.id)));
  }

  enabled() {
    return !!(process.env.R2_S3_ACCESS_KEY_ID?.trim() && process.env.R2_S3_SECRET_ACCESS_KEY?.trim());
  }

  private client(accountId: string) {
    if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new BadRequestException('Configure the Cloudflare account before uploading.');
    const accessKeyId = process.env.R2_S3_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.R2_S3_SECRET_ACCESS_KEY?.trim();
    if (!accessKeyId || !secretAccessKey) throw new ServiceUnavailableException('Files over 300 MB require R2 S3 credentials on the server.');
    return new S3Client({
      region: 'auto', endpoint: `https://${accountId}.r2.cloudflarestorage.com`, forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey }, maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED',
    });
  }

  async start(owner: string, bucket: string, key: string, size: unknown, rawType: unknown, signal: AbortSignal): Promise<R2MultipartStart> {
    if (!this.enabled()) throw new ServiceUnavailableException('Files over 300 MB require R2 S3 credentials on the server.');
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= R2_MAX_UPLOAD_BYTES) {
      throw new BadRequestException('Multipart upload requires a file size over 300 MB.');
    }
    if (size > R2_MULTIPART_MAX_BYTES) throw new PayloadTooLargeException('This file would exceed the R2 limit of 10,000 upload parts.');
    if (this.uploads.size + this.starting >= maxOpenUploads) throw new ConflictException('Finish or cancel an active upload before starting another.');
    this.starting += 1;
    try {
      const contentType = objectContentType(rawType);
      const upload = await this.r2.multipartWrite(bucket, key, undefined, async accountId => {
        if (signal.aborted) throw new BadRequestException('Upload canceled.');
        const client = this.client(accountId);
        const target = { Bucket: bucket, Key: key };
        try {
          // Keep the initiation response so CloudGate can abort the new upload if the browser has disconnected.
          const { UploadId } = await client.send(new CreateMultipartUploadCommand({ ...target, ContentType: contentType }),
            { abortSignal: AbortSignal.timeout(requestTimeout) });
          if (!UploadId) throw new BadGatewayException('R2 did not return a multipart upload ID.');
          const upload: Upload = {
            id: randomUUID(), owner, accountId, params: { ...target, UploadId }, size, contentType, client,
            parts: new Map(), controller: new AbortController(), expiresAt: Date.now() + lifetime,
          };
          this.uploads.set(upload.id, upload);
          return upload;
        } catch (error) {
          client.destroy();
          logServerError('R2MultipartService.start', error, { provider: 'Cloudflare R2', stage: 'start multipart', bytes: size });
          throw new BadGatewayException('Could not start the R2 multipart upload. Check the configured S3 credentials.', { cause: error });
        }
      });
      if (signal.aborted) {
        await this.discard(upload);
        throw new BadRequestException('Upload canceled.');
      }
      return { id: upload.id, partSize: R2_MULTIPART_PART_BYTES };
    } finally {
      this.starting -= 1;
    }
  }

  uploadPart(owner: string, bucket: string, id: string, number: number, length: number, body: Readable, connection: AbortSignal) {
    const upload = this.lookup(owner, bucket, id);
    const expected = Math.min(R2_MULTIPART_PART_BYTES, upload.size - (number - 1) * R2_MULTIPART_PART_BYTES);
    if (!Number.isInteger(number) || number < 1 || expected <= 0 || length !== expected) {
      throw new BadRequestException('The upload part number or size is invalid.');
    }
    return this.run(upload, async signal => {
      const chunks: Buffer[] = [];
      let received = 0;
      const interrupt = () => body.destroy();
      signal.addEventListener('abort', interrupt, { once: true });
      try {
        for await (const chunk of body) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          received += bytes.length;
          if (received > length) break;
          chunks.push(bytes);
        }
      } finally {
        signal.removeEventListener('abort', interrupt);
      }
      if (signal.aborted || connection.aborted || received !== length) throw new BadRequestException('The upload part was interrupted.');
      // Stage just this part so the provider receives the verified length and a fixed request body.
      try {
        const { ETag } = await upload.client.send(new UploadPartCommand({
          ...upload.params, PartNumber: number, Body: Buffer.concat(chunks, length), ContentLength: length,
        }), { abortSignal: AbortSignal.any([signal, connection, AbortSignal.timeout(requestTimeout)]) });
        if (!ETag) throw new Error('Missing R2 ETag');
        upload.parts.set(number, ETag);
      } catch (error) {
        logServerError('R2MultipartService.uploadPart', error, { provider: 'Cloudflare R2', part: number, bytes: length,
          severity: signal.aborted || connection.aborted ? 'warn' : 'error' });
        throw new BadGatewayException('R2 could not confirm this upload part.', { cause: error });
      }
    });
  }

  complete(owner: string, bucket: string, id: string): Promise<R2Object> {
    const upload = this.lookup(owner, bucket, id);
    if (upload.parts.size !== Math.ceil(upload.size / R2_MULTIPART_PART_BYTES)) {
      throw new ConflictException('Upload all parts before completing the file.');
    }
    return this.run(upload, signal => this.r2.multipartWrite(bucket, upload.params.Key, upload.accountId, async () => {
      if (signal.aborted) throw new BadRequestException('Upload canceled.');
      try {
        await upload.client.send(new CompleteMultipartUploadCommand({
          ...upload.params, IfNoneMatch: '*', MultipartUpload: { Parts: [...upload.parts].sort(([a], [b]) => a - b)
            .map(([PartNumber, ETag]) => ({ PartNumber, ETag })) },
        }), { abortSignal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]) });
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
        if (status === 412 || status === 409) throw new ConflictException('A file already uses this name or was changed during upload.', { cause: error });
        throw new BadGatewayException('R2 could not confirm completion. Refresh the folder before retrying.', { cause: error });
      }
      this.release(upload);
      return {
        key: upload.params.Key, name: r2ObjectName(upload.params.Key), size: upload.size,
        contentType: upload.contentType, last_modified: new Date().toISOString(),
      };
    }));
  }

  async cancel(owner: string, bucket: string, id: string) {
    const upload = this.uploads.get(id);
    if (!upload) return;
    if (upload.owner !== owner || upload.params.Bucket !== bucket) throw new NotFoundException('This upload session has expired.');
    await this.discard(upload);
  }

  private lookup(owner: string, bucket: string, id: string) {
    const upload = this.uploads.get(id);
    if (!upload || upload.owner !== owner || upload.params.Bucket !== bucket || upload.expiresAt <= Date.now() ||
        upload.controller.signal.aborted) throw new NotFoundException('This upload session has expired.');
    return upload;
  }

  private async run<T>(upload: Upload, work: (signal: AbortSignal) => Promise<T>) {
    if (upload.active) throw new ConflictException('Wait for the active upload request.');
    upload.expiresAt = Date.now() + lifetime;
    const operation = work(upload.controller.signal);
    upload.active = operation;
    try {
      return await operation;
    } finally {
      upload.active = undefined;
      upload.expiresAt = Date.now() + lifetime;
    }
  }

  private discard(upload: Upload) {
    if (upload.cleanup) return upload.cleanup;
    upload.controller.abort();
    upload.cleanup = (async () => {
      await upload.active?.catch(() => undefined);
      if (!this.uploads.has(upload.id)) return;
      try {
        await upload.client.send(new AbortMultipartUploadCommand(upload.params), { abortSignal: AbortSignal.timeout(15_000) });
      } catch (error) {
        if ((error as Error)?.name !== 'NoSuchUpload') throw new BadGatewayException('CloudGate will retry cleanup of the unfinished R2 upload.', { cause: error });
      }
      this.release(upload);
    })().finally(() => { upload.cleanup = undefined; });
    return upload.cleanup;
  }

  private release(upload: Upload) {
    this.uploads.delete(upload.id);
    upload.client.destroy();
  }
}
