import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  RawBodyRequest,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import { Request } from 'express';

/** HubSpot asks to reject requests whose timestamp is older than 5 minutes. */
export const HUBSPOT_MAX_REQUEST_AGE_MS = 5 * 60 * 1000;

/**
 * Characters HubSpot decodes in the query string before signing.
 * https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/request-validation
 */
const QUERY_DECODINGS: Record<string, string> = {
  '%3A': ':',
  '%2F': '/',
  '%3F': '?',
  '%40': '@',
  '%21': '!',
  '%24': '$',
  '%27': "'",
  '%28': '(',
  '%29': ')',
  '%2A': '*',
  '%2C': ',',
  '%3B': ';',
};

export function normalizeUriForSignature(uri: string): string {
  const withoutFragment = uri.split('#')[0];
  const queryStart = withoutFragment.indexOf('?');
  if (queryStart === -1) {
    return withoutFragment;
  }

  const base = withoutFragment.slice(0, queryStart + 1);
  const query = withoutFragment
    .slice(queryStart + 1)
    .replace(/%(3A|2F|3F|40|21|24|27|28|29|2A|2C|3B)/gi, (match) => {
      return QUERY_DECODINGS[match.toUpperCase()];
    });

  return base + query;
}

/**
 * HubSpot request signature v3:
 * base64(HMAC-SHA256(clientSecret, method + uri + rawBody + timestamp)).
 */
export function computeHubSpotSignatureV3(
  clientSecret: string,
  method: string,
  uri: string,
  rawBody: string,
  timestamp: string,
): string {
  const source = `${method}${normalizeUriForSignature(uri)}${rawBody}${timestamp}`;
  return createHmac('sha256', clientSecret)
    .update(source, 'utf8')
    .digest('base64');
}

/**
 * Rejects HubSpot webhook calls that were not signed with the app's client
 * secret or that are older than 5 minutes (replay protection).
 */
@Injectable()
export class HubSpotSignatureGuard implements CanActivate {
  private readonly logger = new Logger(HubSpotSignatureGuard.name);

  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<RawBodyRequest<Request>>();
    const signature = request.header('x-hubspot-signature-v3');
    const timestamp = request.header('x-hubspot-request-timestamp');

    // Without a secret, anyone could sign with the empty key: the webhook
    // stays closed until HubSpot is configured.
    const clientSecret = this.configService
      .get<string>('HUBSPOT_CLIENT_SECRET')
      ?.trim();
    if (!clientSecret) {
      throw this.reject('HUBSPOT_CLIENT_SECRET is not configured');
    }

    if (!signature || !timestamp) {
      throw this.reject('Missing HubSpot signature headers');
    }

    const age = Math.abs(Date.now() - Number(timestamp));
    if (!Number.isFinite(age) || age > HUBSPOT_MAX_REQUEST_AGE_MS) {
      throw this.reject('HubSpot request timestamp outside the allowed window');
    }

    const expected = computeHubSpotSignatureV3(
      clientSecret,
      request.method,
      this.resolvePublicUrl(request),
      request.rawBody?.toString('utf8') ?? '',
      timestamp,
    );

    if (!this.safeEqual(signature, expected)) {
      throw this.reject('Invalid HubSpot signature');
    }

    return true;
  }

  /**
   * HubSpot signs the URL configured in the app. Behind a proxy or tunnel
   * the URL the app sees is different, so HUBSPOT_WEBHOOK_URL can pin it.
   */
  private resolvePublicUrl(request: Request): string {
    const configuredUrl = this.configService.get<string>('HUBSPOT_WEBHOOK_URL');
    if (configuredUrl) {
      return configuredUrl;
    }

    return `${request.protocol}://${request.get('host')}${request.originalUrl}`;
  }

  private safeEqual(received: string, expected: string): boolean {
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private reject(reason: string): UnauthorizedException {
    this.logger.warn(`Rejected HubSpot webhook: ${reason}`);
    return new UnauthorizedException(reason);
  }
}
