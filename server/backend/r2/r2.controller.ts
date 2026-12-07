import { Body, Controller, Delete, Get, Header, HttpException, HttpStatus, Param, PayloadTooLargeException, Post, Req, StreamableFile, UnsupportedMediaTypeException } from '@nestjs/common';
import type { Request } from 'express';
import { objectContentType, R2Service } from './r2.service';
import { R2Bucket, R2BucketDeletePreview, R2BucketURL, R2Object, RequestResponse } from '../shared/types';
import { R2_BINARY_CONTENT_TYPE, R2_MAX_UPLOAD_BYTES, R2_OBJECT_CONTENT_TYPE_HEADER } from '../shared/r2-objects';

@Controller('r2')
export class R2Controller {
  constructor(private readonly r2Service: R2Service) {}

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
  async createFolder(@Param('bucket') bucket: string, @Body('key') key: unknown): Promise<RequestResponse<R2Object>> {
    return { success: true, result: await this.r2Service.createFolder(bucket, key) };
  }

  @Get(':bucket/objects/:key')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async getR2Object(@Param('bucket') bucket: string, @Param('key') key: string) {
    const object = await this.r2Service.getR2Object(bucket, key);
    const length = Number(object.length);
    return new StreamableFile(object.data, {
      type: objectContentType(object.contentType), disposition: 'attachment',
      length: Number.isSafeInteger(length) && length >= 0 ? length : undefined,
    });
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
    // The binary transport keeps Nest's JSON and form parsers away from object bytes.
    if (request.get('content-type') !== R2_BINARY_CONTENT_TYPE ||
        (request.get('content-encoding') && request.get('content-encoding') !== 'identity')) {
      throw new UnsupportedMediaTypeException('Use the binary R2 upload endpoint for file contents.');
    }
    const rawLength = request.get('content-length') ?? (request.get('transfer-encoding') ? '' : '0');
    if (!/^\d+$/.test(rawLength)) throw new HttpException('The file size is required to upload an R2 object.', HttpStatus.LENGTH_REQUIRED);
    const length = Number(rawLength);
    if (length > R2_MAX_UPLOAD_BYTES) throw new PayloadTooLargeException('Upload files up to 300 MB each.');

    const controller = new AbortController();
    const onClose = () => { if (!request.complete) controller.abort(); };
    request.once('close', onClose);
    try {
      const type = objectContentType(request.get(R2_OBJECT_CONTENT_TYPE_HEADER));
      const result = await this.r2Service.uploadObject(bucket, key, request, length, type, controller.signal);
      return { success: true, result };
    } finally {
      request.off('close', onClose);
    }
  }

  @Delete(':bucket/objects/:key')
  async deleteR2Object(@Param('bucket') bucket: string, @Param('key') key: string): Promise<RequestResponse<void>> {
    await this.r2Service.deleteR2Object(bucket, key);
    return { success: true };
  }
}
