import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, timingSafeEqual } from 'crypto';

/**
 * Issues access tokens to integrated systems (CRM, ERP, scheduling) using a
 * client-credentials style exchange: only callers that know the configured
 * AUTH_CLIENT_ID / AUTH_CLIENT_SECRET pair receive a JWT.
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  login(clientId: string, clientSecret: string): string {
    const expectedClientId =
      this.configService.getOrThrow<string>('AUTH_CLIENT_ID');
    const expectedClientSecret =
      this.configService.getOrThrow<string>('AUTH_CLIENT_SECRET');

    const validId = this.safeEqual(clientId, expectedClientId);
    const validSecret = this.safeEqual(clientSecret, expectedClientSecret);

    if (!validId || !validSecret) {
      throw new UnauthorizedException('Invalid client credentials');
    }

    return this.jwtService.sign({ sub: clientId });
  }

  /**
   * Constant-time comparison. Hashing first gives both buffers the same
   * length, so the comparison leaks neither content nor length.
   */
  private safeEqual(received: string, expected: string): boolean {
    const hash = (value: string) =>
      createHash('sha256')
        .update(value ?? '')
        .digest();

    return timingSafeEqual(hash(received), hash(expected));
  }
}
