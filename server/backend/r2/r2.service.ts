import { Injectable } from '@nestjs/common';
import { CloudflareService } from '../cloudflare/cloudflare.service';

@Injectable()
export class R2Service {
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
    return this.cloudflare.getR2Objects(bucket);
  }

  async createR2Object(bucket: string, key: string, body: Buffer) {
    return this.cloudflare.createR2Object(bucket, key, body);
  }

  async deleteR2Object(bucket: string, key: string) {
    return this.cloudflare.deleteR2Object(bucket, key);
  }

  async getR2Object(bucket: string, key: string) {
    return this.cloudflare.getR2Object(bucket, key);
  }
}
