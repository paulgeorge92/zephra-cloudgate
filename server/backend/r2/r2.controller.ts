import { Body, Controller, Delete, Get, Header, HttpException, HttpStatus, Param, ParseIntPipe, PayloadTooLargeException, Post, Put, Req, Res, StreamableFile, UnauthorizedException, UnsupportedMediaTypeException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiAccess } from '../auth/api-access.decorator';
import { objectContentType, R2Service } from './r2.service';
import { R2Bucket, R2BucketDeletePreview, R2BucketURL, R2DownloadGrant, R2MultipartStart, R2Object, R2TransferOptions, RequestResponse } from '../shared/types';
import { R2_BINARY_CONTENT_TYPE, R2_MAX_UPLOAD_BYTES, R2_MULTIPART_PART_BYTES, R2_OBJECT_CONTENT_TYPE_HEADER } from '../shared/r2-objects';
import { r2DownloadCookie, R2DownloadsService } from './r2-downloads.service';
import { R2MultipartService } from './r2-multipart.service';

function binaryLength(request: Request, limit: number) {
  // The binary transport keeps Nest's JSON and form parsers away from object bytes.
  if (request.get('content-type') !== R2_BINARY_CONTENT_TYPE ||
      (request.get('content-encoding') && request.get('content-encoding') !== 'identity')) {
    throw new UnsupportedMediaTypeException('Use the binary R2 upload endpoint for file contents.');
  }
  const rawLength = request.get('content-length') ?? (request.get('transfer-encoding') ? '' : '0');
  if (!/^\d+$/.test(rawLength)) throw new HttpException('The file size is required to upload an R2 object.', HttpStatus.LENGTH_REQUIRED);
  const length = Number(rawLength);
  if (length > limit) throw new PayloadTooLargeException('This request exceeds the R2 upload size limit.');
  return length;
}

async function untilDisconnected<T>(request: Request, work: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const response = request.res;
  const onClose = () => { if (!response?.writableFinished) controller.abort(); };
  response?.once('close', onClose);
  if (response?.destroyed) onClose();
  try {
    return await work(controller.signal);
  } finally {
    response?.off('close', onClose);
  }
}

function accountUser(request: Request) {
  const user = request.user as { id?: unknown } | undefined;
  if (typeof user?.id !== 'string') throw new UnauthorizedException();
  return user.id;
}

function streamObject(object: Awaited<ReturnType<R2Service['getR2Object']>>, filename?: string) {
  const length = Number(object.length);
  return new StreamableFile(object.data, {
    type: objectContentType(object.contentType),
    disposition: filename ? `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16))}` : 'attachment',
    length: Number.isSafeInteger(length) && length >= 0 ? length : undefined,
  });
}

@Controller('r2')
export class R2Controller {
  constructor(private readonly r2Service: R2Service, private readonly multipart: R2MultipartService,
    private readonly downloads: R2DownloadsService) {}

  @Get('transfers/options')
  @Header('Cache-Control', 'no-store')
  transferOptions(): RequestResponse<R2TransferOptions> {
    return { success: true, result: { multipart: this.multipart.enabled() } };
  }

  @Get()
  async findAll(): Promise<RequestResponse<R2Bucket[]>> {
    const response = await this.r2Service.findAll();
    return { ...response, result: response.result as R2Bucket[] };
  }

  @Get(':bucket')
  async findOne(@Param('bucket') bucket: string): Promise<RequestResponse<R2Bucket>> {
    const response = await this.r2Service.findOne(bucket);
    return { ...response, result: response.result as R2Bucket };
  }

  @Post(':bucket')
  async createBucket(@Param('bucket') bucket: string): Promise<RequestResponse<R2Bucket>> {
    return { success: true, result: await this.r2Service.createBucket(bucket) };
  }

  @Get(':bucket/delete-preview')
  @Header('Cache-Control', 'no-store')
  async getBucketDeletePreview(@Param('bucket') bucket: string): Promise<RequestResponse<R2BucketDeletePreview>> {
    return { success: true, result: await this.r2Service.getBucketDeletePreview(bucket) };
  }

  @Delete(':bucket')
  async deleteBucket(@Param('bucket') bucket: string): Promise<RequestResponse<void>> {
    await this.r2Service.deleteBucket(bucket);
    return { success: true };
  }

  @Get(':bucket/domain')
  @Header('Cache-Control', 'no-store')
  async getBucketDomains(@Param('bucket') bucket: string): Promise<RequestResponse<R2BucketURL | null>> {
    return { success: true, result: await this.r2Service.getBucketDomains(bucket) };
  }

  @Get(':bucket/objects')
  @Header('Cache-Control', 'no-store')
  async getBucketObjects(@Param('bucket') bucket: string): Promise<RequestResponse<R2Object[]>> {
    return { success: true, result: await this.r2Service.getBucketObjects(bucket) };
  }

  @Post(':bucket/folders')
  async createFolder(@Param('bucket') bucket: string, @Body('key') key: unknown, @Req() request: Request): Promise<RequestResponse<R2Object>> {
    return { success: true, result: await untilDisconnected(request, signal => this.r2Service.createFolder(bucket, key, signal)) };
  }

  @Get(':bucket/objects/:key')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async getR2Object(@Param('bucket') bucket: string, @Param('key') key: string) {
    return streamObject(await this.r2Service.getR2Object(bucket, key));
  }

  @Post(':bucket/objects/:key/download')
  @Header('Cache-Control', 'no-store')
  async issueDownload(@Param('bucket') bucket: string, @Param('key') key: string,
    @Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<RequestResponse<R2DownloadGrant>> {
    const id = accountUser(request);
    // The global JWT guard verified this bearer and its session before entering this handler.
    const payload = JSON.parse(Buffer.from(request.get('authorization')!.split('.')[1], 'base64url').toString()) as { ver: number; exp: number };
    if (!Number.isSafeInteger(payload.ver) || !Number.isSafeInteger(payload.exp)) throw new UnauthorizedException();
    const grant = await this.downloads.issue(bucket, key, { id, version: payload.ver, expiresAt: payload.exp * 1_000 });
    response.cookie(r2DownloadCookie, grant.secret, {
      httpOnly: true, sameSite: 'strict', secure: request.secure || request.get('x-forwarded-proto') === 'https',
      path: `/api/v1/r2/downloads/${grant.id}`, maxAge: grant.maxAge,
    });
    return { success: true, result: { id: grant.id } };
  }

  @Get('downloads/:id')
  @ApiAccess('public')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox allow-downloads")
  async download(@Param('id') id: string, @Req() request: Request) {
    const grant = await this.downloads.take(id, request.get('cookie'));
    const filename = grant.key.replace(/\/$/, '').split('/').at(-1) || 'download';
    return streamObject(await this.r2Service.getR2Object(grant.bucket, grant.key, grant.accountId), filename);
  }

  @Get(':bucket/objects/:key/preview')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async previewObject(@Param('bucket') bucket: string, @Param('key') key: string) {
    const preview = await this.r2Service.previewObject(bucket, key);
    return new StreamableFile(preview.data, { type: preview.type, disposition: 'attachment' });
  }

  @Post(':bucket/objects/:key')
  async createR2Object(@Param('bucket') bucket: string, @Param('key') key: string, @Req() request: Request): Promise<RequestResponse<R2Object>> {
    const length = binaryLength(request, R2_MAX_UPLOAD_BYTES);
    const type = objectContentType(request.get(R2_OBJECT_CONTENT_TYPE_HEADER));
    return { success: true, result: await untilDisconnected(request, signal => this.r2Service.uploadObject(bucket, key, request, length, type, signal)) };
  }

  @Post(':bucket/objects/:key/multipart')
  async startMultipart(@Param('bucket') bucket: string, @Param('key') key: string, @Body('size') size: unknown,
    @Body('contentType') type: unknown, @Req() request: Request): Promise<RequestResponse<R2MultipartStart>> {
    return { success: true, result: await untilDisconnected(request, signal =>
      this.multipart.start(accountUser(request), bucket, key, size, type, signal)) };
  }

  @Put(':bucket/multipart/:id/parts/:part')
  async uploadPart(@Param('bucket') bucket: string, @Param('id') id: string,
    @Param('part', ParseIntPipe) part: number, @Req() request: Request): Promise<RequestResponse<void>> {
    const length = binaryLength(request, R2_MULTIPART_PART_BYTES);
    await untilDisconnected(request, signal => this.multipart.uploadPart(accountUser(request), bucket, id, part, length, request, signal));
    return { success: true };
  }

  @Post(':bucket/multipart/:id/complete')
  async completeMultipart(@Param('bucket') bucket: string, @Param('id') id: string, @Req() request: Request): Promise<RequestResponse<R2Object>> {
    return { success: true, result: await this.multipart.complete(accountUser(request), bucket, id) };
  }

  @Delete(':bucket/multipart/:id')
  async cancelMultipart(@Param('bucket') bucket: string, @Param('id') id: string, @Req() request: Request): Promise<RequestResponse<void>> {
    await this.multipart.cancel(accountUser(request), bucket, id);
    return { success: true };
  }

  @Delete(':bucket/objects/:key')
  async deleteR2Object(@Param('bucket') bucket: string, @Param('key') key: string): Promise<RequestResponse<void>> {
    await this.r2Service.deleteR2Object(bucket, key);
    return { success: true };
  }
}
