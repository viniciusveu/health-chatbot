import {
  ExecutionContext,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  computeHubSpotSignatureV3,
  HubSpotSignatureGuard,
  HUBSPOT_MAX_REQUEST_AGE_MS,
  normalizeUriForSignature,
} from './hubspot-signature.guard';

const SECRET = 'hubspot-client-secret';
const NOW = 1_765_300_000_000;
const URL = 'https://chatbot.test/integrations/hubspot/webhook';
const BODY = JSON.stringify([
  { eventId: 1, subscriptionType: 'deal.propertyChange', objectId: 10 },
]);

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

function buildContext(headers: Record<string, string>, rawBody = BODY) {
  const request = {
    method: 'POST',
    protocol: 'https',
    originalUrl: '/integrations/hubspot/webhook',
    rawBody: Buffer.from(rawBody),
    get: (name: string) => (name === 'host' ? 'chatbot.test' : undefined),
    header: (name: string) => headers[name.toLowerCase()],
  };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function buildGuard(env: Record<string, string> = {}) {
  const values = { HUBSPOT_CLIENT_SECRET: SECRET, ...env };
  const configService = {
    get: (key: string) => values[key],
    getOrThrow: (key: string) => values[key],
  } as unknown as ConfigService;
  return new HubSpotSignatureGuard(configService);
}

function signedHeaders(
  overrides: { secret?: string; url?: string; body?: string; ts?: number } = {},
) {
  const timestamp = String(overrides.ts ?? NOW);
  return {
    'x-hubspot-request-timestamp': timestamp,
    'x-hubspot-signature-v3': computeHubSpotSignatureV3(
      overrides.secret ?? SECRET,
      'POST',
      overrides.url ?? URL,
      overrides.body ?? BODY,
      timestamp,
    ),
  };
}

describe('normalizeUriForSignature', () => {
  it('decodes the reserved characters HubSpot lists, only in the query string', () => {
    expect(
      normalizeUriForSignature(
        'https://x.test/a%3Ab?email=a%40b.com&next=%2Fhome%3Fx%3D1#frag',
      ),
    ).toBe('https://x.test/a%3Ab?email=a@b.com&next=/home?x%3D1');
  });

  it('keeps URLs without query string untouched', () => {
    expect(normalizeUriForSignature(URL)).toBe(URL);
  });
});

describe('HubSpotSignatureGuard', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => jest.restoreAllMocks());

  it('accepts a request signed with the client secret', () => {
    expect(buildGuard().canActivate(buildContext(signedHeaders()))).toBe(true);
  });

  it('uses HUBSPOT_WEBHOOK_URL when the app runs behind a proxy', () => {
    const publicUrl = 'https://public.example.com/hooks/hubspot';
    const guard = buildGuard({ HUBSPOT_WEBHOOK_URL: publicUrl });

    expect(
      guard.canActivate(buildContext(signedHeaders({ url: publicUrl }))),
    ).toBe(true);
  });

  it('rejects every request while the client secret is not configured', () => {
    const guard = buildGuard({ HUBSPOT_CLIENT_SECRET: '' });

    expect(() =>
      guard.canActivate(buildContext(signedHeaders({ secret: '' }))),
    ).toThrow(UnauthorizedException);
  });

  it('rejects a request without signature headers', () => {
    expect(() => buildGuard().canActivate(buildContext({}))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a request signed with another secret', () => {
    const headers = signedHeaders({ secret: 'attacker-secret' });

    expect(() => buildGuard().canActivate(buildContext(headers))).toThrow(
      new UnauthorizedException('Invalid HubSpot signature'),
    );
  });

  it('rejects a request whose body was tampered with', () => {
    const headers = signedHeaders();
    const tampered = BODY.replace('"objectId":10', '"objectId":11');

    expect(() =>
      buildGuard().canActivate(buildContext(headers, tampered)),
    ).toThrow(new UnauthorizedException('Invalid HubSpot signature'));
  });

  it('rejects a replayed request older than 5 minutes', () => {
    const headers = signedHeaders({ ts: NOW - HUBSPOT_MAX_REQUEST_AGE_MS - 1 });

    expect(() => buildGuard().canActivate(buildContext(headers))).toThrow(
      new UnauthorizedException(
        'HubSpot request timestamp outside the allowed window',
      ),
    );
  });

  it('rejects a non numeric timestamp', () => {
    const headers = { ...signedHeaders(), 'x-hubspot-request-timestamp': 'x' };

    expect(() => buildGuard().canActivate(buildContext(headers))).toThrow(
      UnauthorizedException,
    );
  });
});
