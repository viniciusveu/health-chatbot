import { ExecutionContext, ForbiddenException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { getExpectedTwilioSignature } from 'twilio';
import {
  TwilioSignatureGuard,
  TwilioSignedUrl,
} from './twilio-signature.guard';

const AUTH_TOKEN = 'test-auth-token';
const LOCAL_URL = 'http://localhost:4000/messages/webhook';
const PUBLIC_URL = 'https://chatbot.example.com/messages/webhook';
const PARAMS = { From: 'whatsapp:+5511999999999', Body: 'sim' };

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

/** The routes the guard protects, as the controller declares them */
class Routes {
  webhook() {}

  @TwilioSignedUrl('TWILIO_STATUS_CALLBACK_URL')
  status() {}
}

function buildContext(
  headers: Record<string, string>,
  route: 'webhook' | 'status' = 'webhook',
): ExecutionContext {
  const request = {
    protocol: 'http',
    originalUrl: `/messages/${route}`,
    path: `/messages/${route}`,
    body: PARAMS,
    get: (name: string) => (name === 'host' ? 'localhost:4000' : undefined),
    header: (name: string) => headers[name.toLowerCase()],
  };

  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => Routes.prototype[route],
  } as unknown as ExecutionContext;
}

function buildGuard(env: Record<string, string>): TwilioSignatureGuard {
  const configService = {
    get: (key: string) => env[key],
    getOrThrow: (key: string) => {
      if (!env[key]) throw new Error(`Missing ${key}`);
      return env[key];
    },
  } as unknown as ConfigService;

  return new TwilioSignatureGuard(configService, new Reflector());
}

describe('TwilioSignatureGuard', () => {
  it('allows a request signed by Twilio for the URL the app received', () => {
    const guard = buildGuard({ TWILIO_AUTH_TOKEN: AUTH_TOKEN });
    const signature = getExpectedTwilioSignature(AUTH_TOKEN, LOCAL_URL, PARAMS);

    expect(
      guard.canActivate(buildContext({ 'x-twilio-signature': signature })),
    ).toBe(true);
  });

  it('uses TWILIO_WEBHOOK_URL when the app runs behind a proxy', () => {
    const guard = buildGuard({
      TWILIO_AUTH_TOKEN: AUTH_TOKEN,
      TWILIO_WEBHOOK_URL: PUBLIC_URL,
    });
    const signature = getExpectedTwilioSignature(
      AUTH_TOKEN,
      PUBLIC_URL,
      PARAMS,
    );

    expect(
      guard.canActivate(buildContext({ 'x-twilio-signature': signature })),
    ).toBe(true);
  });

  it('rejects a request without the signature header', () => {
    const guard = buildGuard({ TWILIO_AUTH_TOKEN: AUTH_TOKEN });

    expect(() => guard.canActivate(buildContext({}))).toThrow(
      new ForbiddenException('Missing Twilio signature'),
    );
  });

  it('rejects a request signed with another auth token', () => {
    const guard = buildGuard({ TWILIO_AUTH_TOKEN: AUTH_TOKEN });
    const forged = getExpectedTwilioSignature(
      'attacker-token',
      LOCAL_URL,
      PARAMS,
    );

    expect(() =>
      guard.canActivate(buildContext({ 'x-twilio-signature': forged })),
    ).toThrow(new ForbiddenException('Invalid Twilio signature'));
  });

  it('rejects a request whose params were tampered with', () => {
    const guard = buildGuard({ TWILIO_AUTH_TOKEN: AUTH_TOKEN });
    const signature = getExpectedTwilioSignature(AUTH_TOKEN, LOCAL_URL, {
      ...PARAMS,
      Body: 'não',
    });

    expect(() =>
      guard.canActivate(buildContext({ 'x-twilio-signature': signature })),
    ).toThrow(ForbiddenException);
  });
});

describe('TwilioSignatureGuard on a route with its own URL setting', () => {
  const STATUS_URL = 'https://chatbot.example.com/messages/status';

  it('checks the signature over that URL', () => {
    const guard = buildGuard({
      TWILIO_AUTH_TOKEN: AUTH_TOKEN,
      TWILIO_WEBHOOK_URL: PUBLIC_URL,
      TWILIO_STATUS_CALLBACK_URL: STATUS_URL,
    });
    const signature = getExpectedTwilioSignature(
      AUTH_TOKEN,
      STATUS_URL,
      PARAMS,
    );

    expect(
      guard.canActivate(
        buildContext({ 'x-twilio-signature': signature }, 'status'),
      ),
    ).toBe(true);
  });

  it('rejects a signature over the webhook URL', () => {
    const guard = buildGuard({
      TWILIO_AUTH_TOKEN: AUTH_TOKEN,
      TWILIO_WEBHOOK_URL: PUBLIC_URL,
      TWILIO_STATUS_CALLBACK_URL: STATUS_URL,
    });
    const signature = getExpectedTwilioSignature(
      AUTH_TOKEN,
      PUBLIC_URL,
      PARAMS,
    );

    expect(() =>
      guard.canActivate(
        buildContext({ 'x-twilio-signature': signature }, 'status'),
      ),
    ).toThrow(ForbiddenException);
  });

  it('rejects every request when the setting is empty, as Twilio was given no URL', () => {
    const guard = buildGuard({
      TWILIO_AUTH_TOKEN: AUTH_TOKEN,
      TWILIO_WEBHOOK_URL: PUBLIC_URL,
    });
    const signature = getExpectedTwilioSignature(
      AUTH_TOKEN,
      'http://localhost:4000/messages/status',
      PARAMS,
    );

    expect(() =>
      guard.canActivate(
        buildContext({ 'x-twilio-signature': signature }, 'status'),
      ),
    ).toThrow(ForbiddenException);
  });

  it('leaves the connection overrides in the fragment out, as Twilio does', () => {
    const guard = buildGuard({
      TWILIO_AUTH_TOKEN: AUTH_TOKEN,
      TWILIO_STATUS_CALLBACK_URL: `${STATUS_URL}#rc=3&rp=ct,rt,5xx`,
    });
    const signature = getExpectedTwilioSignature(
      AUTH_TOKEN,
      STATUS_URL,
      PARAMS,
    );

    expect(
      guard.canActivate(
        buildContext({ 'x-twilio-signature': signature }, 'status'),
      ),
    ).toBe(true);
  });
});
