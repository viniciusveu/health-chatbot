import {
  CallHandler,
  ExecutionContext,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { LoggingInterceptor } from './logging.interceptor';

const SECRET = 'a_long_random_secret';
const PHONE = '5511999990000';
const MESSAGE = 'estou com dor no peito';

function httpContext(request: object): ExecutionContext {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function rpcContext(pattern: string, data: object): ExecutionContext {
  return {
    getType: () => 'rpc',
    switchToRpc: () => ({
      getData: () => data,
      getContext: () => ({ getPattern: () => pattern }),
    }),
  } as unknown as ExecutionContext;
}

const handler = (result: unknown): CallHandler => ({
  handle: () => of(result),
});

describe('LoggingInterceptor', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    const record = (...args: unknown[]) => {
      logged.push(args.map((arg) => JSON.stringify(arg)).join(' '));
    };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(record);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(record);
  });

  afterEach(() => jest.restoreAllMocks());

  it('logs an HTTP request without its body, query string or response', async () => {
    const request = {
      method: 'POST',
      path: '/auth/login',
      url: '/auth/login?token=abc',
      body: { clientId: 'crm', clientSecret: SECRET },
    };

    await lastValueFrom(
      new LoggingInterceptor().intercept(
        httpContext(request),
        handler({ access_token: 'eyJhbGciOi.issued.token' }),
      ),
    );

    const output = logged.join('\n');
    expect(output).toContain('HTTP POST /auth/login handled in');
    expect(output).not.toContain(SECRET);
    expect(output).not.toContain('token=abc');
    expect(output).not.toContain('eyJhbGciOi');
  });

  it('logs a queue message by pattern and event id, not by content', async () => {
    const data = { eventId: 42, From: `whatsapp:+${PHONE}`, Body: MESSAGE };

    await lastValueFrom(
      new LoggingInterceptor().intercept(
        rpcContext('message-received', data),
        handler(undefined),
      ),
    );

    const output = logged.join('\n');
    expect(output).toContain('RMQ message-received (event 42) handled in');
    expect(output).not.toContain(PHONE);
    expect(output).not.toContain(MESSAGE);
  });

  it('logs a failure by error class and status, not by its message', async () => {
    const failing: CallHandler = {
      handle: () =>
        throwError(() => new UnauthorizedException(`bad secret ${SECRET}`)),
    };

    await expect(
      lastValueFrom(
        new LoggingInterceptor().intercept(
          httpContext({ method: 'POST', path: '/auth/login' }),
          failing,
        ),
      ),
    ).rejects.toThrow(UnauthorizedException);

    const output = logged.join('\n');
    expect(output).toContain('HTTP POST /auth/login failed in');
    expect(output).toContain('UnauthorizedException 401');
    expect(output).not.toContain(SECRET);
  });
});
