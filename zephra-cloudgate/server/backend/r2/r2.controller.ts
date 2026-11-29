import { Controller, Get, Delete, Param, UseGuards, Post, Body, Res, Req } from '@nestjs/common';
import { Response } from 'express';
import { R2Service } from './r2.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { R2Bucket, R2BucketURL, R2Object, RequestResponse } from '../shared/types';

@UseGuards(JwtAuthGuard)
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
    const response = await this.r2Service.createBucket(bucket);
    return { ...response, result: response.result as R2Bucket };
  }

  @Delete(':bucket')
  async deleteBucket(@Param('bucket') bucket: string): Promise<RequestResponse<void>> {
    const response = await this.r2Service.deleteBucket(bucket);
    return { ...response, result: undefined };
  }

  @Get(':bucket/domain')
  async getBucketDomains(@Param('bucket') bucket: string): Promise<RequestResponse<R2BucketURL | null>> {
    const response = await this.r2Service.getBucketDomains(bucket);
    const domain: R2BucketURL | null = response.domain ? { domain: response.domain, isDevURL: response.isDevURL } : null;
    return { ...response, result: domain };
  }

  @Get(':bucket/objects')
  async getBucketObjects(@Param('bucket') bucket: string): Promise<RequestResponse<R2Object[]>> {
    const response = await this.r2Service.getBucketObjects(bucket);
    return {
      ...response,
      result: response.result.map(
        (obj): R2Object => ({
          key: obj.key,
          name: obj.key.split('/').pop() || obj.key,
          size: obj.size,
          last_modified: obj.last_modified,
          contentType: obj.http_metadata.contentType,
          custom_metadata: obj.custom_metadata
        })
      )
    };
  }

  @Get(':bucket/objects/:key')
  async getR2Object(@Param('bucket') bucket: string, @Param('key') key: string, @Req() req: Request, @Res() res: Response): Promise<any> {
    const response = await this.r2Service.getR2Object(bucket, decodeURIComponent(key));
    res.setHeader('Content-Type', req.headers['accept']);
    res.send(response);
  }

  @Post(':bucket/objects/:key')
  async createR2Object(@Param('bucket') bucket: string, @Param('key') key: string, @Body() body: Buffer): Promise<RequestResponse<R2Object>> {
    const response = await this.r2Service.createR2Object(bucket, key, body);
    return {
      ...response,
      result: {
        key: response.result.key,
        name: response.result.key.split('/').pop() || response.result.key,
        size: response.result.size,
        last_modified: response.result.last_modified,
        contentType: response.result.http_metadata.contentType,
        custom_metadata: response.result.custom_metadata
      }
    };
  }

  @Delete(':bucket/objects/:key')
  async deleteR2Object(@Param('bucket') bucket: string, @Param('key') key: string): Promise<RequestResponse<void>> {
    const response = await this.r2Service.deleteR2Object(bucket, key);
    return { ...response, result: undefined };
  }
}
