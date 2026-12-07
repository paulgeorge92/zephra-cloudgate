import { Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { AuthService } from '../auth/auth.service';
import { SetupService } from '../setup/setup.service';
import { R2Service } from './r2.service';

const grantLifetime = 60_000;
const grantLimit = 128;
export const r2DownloadCookie = 'cloudgate-r2-download';

type Issuer = { id: string; version: number; expiresAt: number };
type Grant = { issuer: Issuer; accountId: string; bucket: string; key: string; secret: string; expiresAt: number };

@Injectable()
export class R2DownloadsService {
  private readonly grants = new Map<string, Grant>();

  constructor(private readonly r2: R2Service, private readonly auth: AuthService, private readonly setup: SetupService) {}

  async issue(bucket: string, key: string, issuer: Issuer) {
    const accountId = await this.r2.downloadAccount(bucket, key);
    const now = Date.now();
    const expiresAt = Math.min(now + grantLifetime, issuer.expiresAt);
    if (expiresAt <= now) throw new UnauthorizedException('Sign in again before downloading this file.');
    for (const [id, grant] of this.grants) {
      if (grant.expiresAt <= now) this.grants.delete(id);
    }
    if (this.grants.size >= grantLimit) throw new ServiceUnavailableException('Too many pending downloads. Try again shortly.');
    const id = randomUUID();
    const secret = randomBytes(32).toString('hex');
    this.grants.set(id, { issuer, accountId, bucket, key, secret, expiresAt });
    return { id, secret, maxAge: expiresAt - now };
  }

  async take(id: string, cookie: string | undefined) {
    const grant = this.grants.get(id);
    const supplied = cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(r2DownloadCookie + '='))?.split('=')[1];
    if (!grant || grant.expiresAt <= Date.now() || !supplied || !/^[a-f0-9]{64}$/.test(supplied) ||
        !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(grant.secret, 'hex'))) {
      throw new NotFoundException('This download has expired. Start it again from the bucket.');
    }
    // Claim before any asynchronous reads so two requests can never redeem the same grant.
    this.grants.delete(id);
    const [, ready] = await Promise.all([
      this.auth.getSessionUser(grant.issuer.id, grant.issuer.version),
      this.setup.isSetupComplete(),
    ]);
    if (!ready) throw new UnauthorizedException('Sign in again to download this file.');
    return grant;
  }
}
