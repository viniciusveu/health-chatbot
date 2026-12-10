import { ArgumentsHost, BadRequestException, Logger } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { RpcException } from '@nestjs/microservices';
import { lastValueFrom, Observable } from 'rxjs';
import { RedactedExceptionFilter } from './redacted-exception.filter';

const PHONE = '5511999990000';
const MESSAGE = 'estou com dor no peito';

function prismaLikeError(): Error {
  return Object.assign(
    new Error(
      `Invalid \`prisma.messageLog.create()\` invocation:\n{ data: { contactInfo: "${PHONE}", msgContent: "${MESSAGE}" } }`,
    ),
    { code: 'P2000' },
  );
}

const host = (type: 'http' | 'rpc') =>
  ({
    getType: () => type,
    getArgByIndex: () => ({}),
  }) as unknown as ArgumentsHost;

describe('RedactedExceptionFilter', () => {
  let logged: unknown[][];
  let reply: jest.Mock;
  let filter: RedactedExceptionFilter;

  beforeEach(() => {
    logged = [];
    for (const method of ['error', 'warn', 'log'] as const) {
      jest
        .spyOn(Logger.prototype, method)
        .mockImplementation((...args: unknown[]) => logged.push(args));
    }
    reply = jest.fn();
    const httpAdapter = { isHeadersSent: () => false, reply, end: jest.fn() };
    filter = new RedactedExceptionFilter({
      httpAdapter,
    } as unknown as HttpAdapterHost);
  });

  afterEach(() => jest.restoreAllMocks());

  const loggedText = () => JSON.stringify(logged);

  it('answers an unexpected HTTP error as Nest does, logging no input', () => {
    filter.catch(prismaLikeError(), host('http'));

    expect(reply).toHaveBeenCalledWith(
      expect.anything(),
      { statusCode: 500, message: 'Internal server error' },
      500,
    );
    expect(logged).toEqual([
      ['Error P2000', expect.stringContaining('    at ')],
    ]);
    expect(loggedText()).not.toContain(PHONE);
    expect(loggedText()).not.toContain(MESSAGE);
  });

  it('keeps the status and public message of an Express middleware error', () => {
    // body-parser's error for a malformed body quotes it.
    const parseError = Object.assign(
      new SyntaxError(`Unexpected token in JSON: {"phone":"${PHONE}"`),
      { expose: true, statusCode: 400, status: 400 },
    );

    filter.catch(parseError, host('http'));

    expect(reply).toHaveBeenCalledWith(
      expect.anything(),
      { statusCode: 400, message: parseError.message },
      400,
    );
    expect(logged).toEqual([
      ['SyntaxError 400', expect.stringContaining('    at ')],
    ]);
  });

  it.each([
    [
      'a thrown { statusCode, message }',
      { statusCode: 413, message: 'Too large' },
      413,
      'Too large',
    ],
    [
      'an http-errors error it must not expose',
      Object.assign(new Error(`db said ${PHONE}`), {
        expose: false,
        statusCode: 503,
        status: 503,
      }),
      503,
      'Service Unavailable',
    ],
  ])(
    'answers %s with the status and message Nest would send',
    (_, thrown, status, message) => {
      filter.catch(thrown, host('http'));

      expect(reply).toHaveBeenCalledWith(
        expect.anything(),
        { statusCode: status, message },
        status,
      );
      expect(loggedText()).not.toContain(PHONE);
    },
  );

  it('logs a thrown falsy value instead of passing it on', () => {
    filter.catch(null, host('http'));

    expect(reply).toHaveBeenCalledWith(
      expect.anything(),
      { statusCode: 500, message: 'Internal server error' },
      500,
    );
    expect(logged).toEqual([['null', undefined]]);
  });

  it('lets an HttpException through without logging it', () => {
    filter.catch(new BadRequestException('Missing field'), host('http'));

    expect(reply).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ statusCode: 400, message: 'Missing field' }),
      400,
    );
    expect(logged).toEqual([]);
  });

  it('answers an unexpected RabbitMQ error as Nest does, logging no input', async () => {
    const result = filter.catch(
      prismaLikeError(),
      host('rpc'),
    ) as Observable<unknown>;

    await expect(lastValueFrom(result)).rejects.toMatchObject({
      status: 'error',
      message: 'Internal server error',
    });
    expect(logged).toEqual([
      ['Error P2000', expect.stringContaining('    at ')],
    ]);
    expect(loggedText()).not.toContain(PHONE);
  });

  it('lets an RpcException through without logging it', async () => {
    const result = filter.catch(
      new RpcException('Invalid appointment'),
      host('rpc'),
    ) as Observable<unknown>;

    await expect(lastValueFrom(result)).rejects.toMatchObject({
      message: 'Invalid appointment',
    });
    expect(logged).toEqual([]);
  });
});
