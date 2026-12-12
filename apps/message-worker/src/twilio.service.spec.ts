import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  isRetryableTwilioError,
  statusCallbackFrom,
  TwilioService,
} from './twilio.service';

const ENV: Record<string, string> = {
  TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000000',
  TWILIO_AUTH_TOKEN: 'test-auth-token',
  TWILIO_PHONE_NUMBER: '+14155238886',
  TWILIO_MAX_RETRIES: '3',
  TWILIO_RETRY_BASE_DELAY_MS: '0',
};

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

function httpError(status: number) {
  return Object.assign(new Error(`[HTTP ${status}]`), { status });
}

function networkError(code: string) {
  return Object.assign(new Error(code), { code });
}

function buildService(env: Record<string, string> = ENV) {
  const configService = {
    get: (key: string) => env[key],
    getOrThrow: (key: string) => env[key],
  } as unknown as ConfigService;

  const service = new TwilioService(configService);
  const create = jest.fn();
  // Replace the real HTTP client so no request leaves the test.
  (service as any).client = { messages: { create } };

  return { service, create };
}

describe('isRetryableTwilioError', () => {
  it.each([429, 503])('retries HTTP %i (request was rejected)', (status) => {
    expect(isRetryableTwilioError(httpError(status))).toBe(true);
  });

  it.each([400, 401, 404, 500, 502, 504])(
    'does not retry HTTP %i (client error or unknown outcome)',
    (status) => {
      expect(isRetryableTwilioError(httpError(status))).toBe(false);
    },
  );

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])(
    'retries %s (request never reached Twilio)',
    (code) => {
      expect(isRetryableTwilioError(networkError(code))).toBe(true);
    },
  );

  it.each(['ECONNRESET', 'ETIMEDOUT'])(
    'does not retry %s (Twilio may have sent the message)',
    (code) => {
      expect(isRetryableTwilioError(networkError(code))).toBe(false);
    },
  );

  it('does not retry unknown errors', () => {
    expect(isRetryableTwilioError(new Error('boom'))).toBe(false);
    expect(isRetryableTwilioError(undefined)).toBe(false);
  });
});

describe('statusCallbackFrom', () => {
  it('adds the connection overrides that make Twilio retry a failed callback', () => {
    expect(
      statusCallbackFrom('https://chatbot.example.com/messages/status'),
    ).toBe('https://chatbot.example.com/messages/status#rc=3&rp=ct,rt,5xx');
  });

  it('keeps overrides already in the setting', () => {
    expect(
      statusCallbackFrom('https://chatbot.example.com/messages/status#rc=1'),
    ).toBe('https://chatbot.example.com/messages/status#rc=1');
  });

  it('is undefined when the setting is empty', () => {
    expect(statusCallbackFrom(undefined)).toBeUndefined();
    expect(statusCallbackFrom('')).toBeUndefined();
  });

  it.each([
    'chatbot.example.com/messages/status',
    'ftp://chatbot.example.com/status',
  ])(
    'stops the worker at startup on %s, which Twilio would reject on every send',
    (setting) => {
      expect(() => statusCallbackFrom(setting)).toThrow(
        /TWILIO_STATUS_CALLBACK_URL/,
      );
    },
  );
});

describe('TwilioService.sendWhatsappMessage', () => {
  it('asks Twilio to report the delivery status when a callback URL is set', async () => {
    const { service, create } = buildService({
      ...ENV,
      TWILIO_STATUS_CALLBACK_URL: 'https://chatbot.example.com/messages/status',
    });
    create.mockResolvedValue({ sid: 'SM123' });

    await service.sendWhatsappMessage('+5511999999999', 'Olá!');

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCallback:
          'https://chatbot.example.com/messages/status#rc=3&rp=ct,rt,5xx',
      }),
    );
  });

  it('sends the message through the WhatsApp channel', async () => {
    const { service, create } = buildService();
    create.mockResolvedValue({ sid: 'SM123' });

    await expect(
      service.sendWhatsappMessage('+5511999999999', 'Olá!'),
    ).resolves.toBe('SM123');
    expect(create).toHaveBeenCalledWith({
      from: 'whatsapp:+14155238886',
      to: 'whatsapp:+5511999999999',
      body: 'Olá!',
    });
  });

  it('retries when Twilio is rate limiting and then succeeds', async () => {
    const { service, create } = buildService();
    create
      .mockRejectedValueOnce(httpError(429))
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValue({ sid: 'SM456' });

    await expect(
      service.sendWhatsappMessage('+5511999999999', 'Olá!'),
    ).resolves.toBe('SM456');
    expect(create).toHaveBeenCalledTimes(3);
  });

  it('gives up after the configured retries', async () => {
    const { service, create } = buildService();
    create.mockRejectedValue(httpError(503));

    await expect(
      service.sendWhatsappMessage('+5511999999999', 'Olá!'),
    ).rejects.toMatchObject({ status: 503 });
    expect(create).toHaveBeenCalledTimes(4);
  });

  it('fails fast on errors that would not succeed on retry', async () => {
    const { service, create } = buildService();
    create.mockRejectedValue(httpError(400));

    await expect(
      service.sendWhatsappMessage('+5511999999999', 'Olá!'),
    ).rejects.toMatchObject({ status: 400 });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
