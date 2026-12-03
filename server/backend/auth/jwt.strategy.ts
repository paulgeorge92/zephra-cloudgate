import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(configService: ConfigService, private auth: AuthService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      jsonWebTokenOptions: { maxAge: '7d' },
      secretOrKey: configService.get<string>('JWT_SECRET') || 'super-secret-key-12345',
    });
  }

  validate(payload: { sub?: string; ver?: number }) {
    if (typeof payload.sub !== 'string' || typeof payload.ver !== 'number' || !Number.isSafeInteger(payload.ver)) {
      throw new UnauthorizedException('Session expired. Sign in again.');
    }
    return this.auth.getSessionUser(payload.sub, payload.ver);
  }
}
