import { HttpException, NotFoundException } from '@nestjs/common';
import { describeError, stackFrames } from './describe-error.helper';

const PHONE = '5511999990000';

class RestException extends Error {
  constructor(
    readonly status: number,
    readonly code: number,
  ) {
    super(`The 'To' number ${PHONE} is not a valid phone number.`);
  }
}

class PrismaClientKnownRequestError extends Error {
  readonly code = 'P2002';
}

describe('describeError', () => {
  it.each([
    [new Error(`failed for ${PHONE}`), 'Error'],
    [new NotFoundException(`no patient ${PHONE}`), 'NotFoundException 404'],
    [new HttpException('teapot', 418), 'HttpException 418'],
    [new RestException(400, 21211), 'RestException 400 21211'],
    [
      new PrismaClientKnownRequestError(`Unique constraint: ${PHONE}`),
      'PrismaClientKnownRequestError P2002',
    ],
    [
      Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      }),
      'Error ECONNREFUSED',
    ],
  ])('names %p as %p, without its message', (error, expected) => {
    expect(describeError(error)).toBe(expected);
  });

  it('follows the cause, which a wrapper would otherwise hide', () => {
    const dbDown = Object.assign(new Error(`insert ${PHONE} failed`), {
      code: 'P1001',
    });
    const wrapped = new Error(`${dbDown}`, { cause: dbDown });

    expect(describeError(wrapped)).toBe('Error <- Error P1001');
  });

  it('follows the error inside a RabbitMQ disconnect event', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED'), {
      code: 'ECONNREFUSED',
    });

    expect(
      describeError({ err: refused, url: 'amqp://user:secret@broker' }),
    ).toBe('object <- Error ECONNREFUSED');
  });

  it('stops on a circular cause', () => {
    const error = new Error('x');
    error.cause = error;

    expect(describeError(error)).toBe('Error <- Error <- Error <- Error');
  });

  it('ignores a "code" that is not an identifier', () => {
    const error = Object.assign(new Error('x'), { code: `call ${PHONE} now` });

    expect(describeError(error)).toBe('Error');
  });

  it.each([
    [`raw ${PHONE}`, 'string'],
    [{ phone: PHONE }, 'object'],
    [undefined, 'undefined'],
    [null, 'null'],
  ])('names a thrown non-Error %p by its type', (thrown, expected) => {
    expect(describeError(thrown)).toBe(expected);
  });
});

describe('stackFrames', () => {
  it('keeps the frames and drops the line that repeats the message', () => {
    const frames = stackFrames(new Error(`failed for ${PHONE}`));

    expect(frames).toMatch(/^\s+at /);
    expect(frames).not.toContain(PHONE);
  });

  it('drops a multi-line message too, even a line that reads like a frame', () => {
    const frames = stackFrames(
      new Error(`Invalid invocation:\n{ phone: "${PHONE}" }\n    at ${PHONE}`),
    );

    expect(frames).not.toContain(PHONE);
  });

  it('keeps async frames that end without a line number', () => {
    const error = new Error(`failed for ${PHONE}`);
    error.stack = [
      `Error: failed for ${PHONE}`,
      '    at send (/app/dist/main.js:10:5)',
      '    at async Promise.all (index 0)',
      '    at async handle (/app/dist/main.js:20:3)',
    ].join('\n');

    expect(stackFrames(error)).toBe(
      [
        '    at send (/app/dist/main.js:10:5)',
        '    at async Promise.all (index 0)',
        '    at async handle (/app/dist/main.js:20:3)',
      ].join('\n'),
    );
  });

  it('returns undefined when there is no stack', () => {
    const error = new Error('x');
    error.stack = undefined;

    expect(stackFrames(error)).toBeUndefined();
    expect(stackFrames('not an error')).toBeUndefined();
  });
});
