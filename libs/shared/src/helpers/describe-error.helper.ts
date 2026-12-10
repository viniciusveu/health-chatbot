/**
 * Names an error for a log line: its class, plus its HTTP status and error
 * code when it has them, e.g. `RestException 400 21211` or
 * `PrismaClientKnownRequestError P2002`. Never its message, which can quote
 * the input: a Prisma error lists the values it was given, a Twilio error the
 * phone number, a JSON parse error the request body. The full error belongs
 * in MessageLog, next to the event it failed.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) {
    return error === null ? 'null' : typeof error;
  }
  const details = [statusOf(error), codeOf(error)].filter(Boolean);
  return [error.constructor.name, ...details].join(' ');
}

/**
 * The stack frames without the message lines above them: they show where
 * an error came from without what it said.
 */
export function stackFrames(error: unknown): string | undefined {
  if (!(error instanceof Error) || !error.stack) return undefined;
  const frames = error.stack.split('\n').filter((line) => V8_FRAME.test(line));
  return frames.length ? frames.join('\n') : undefined;
}

/** `    at fn (file.ts:12:5)`, `    at file.ts:12:5`, `    at <anonymous>`. */
const V8_FRAME = /^ {4}at .*(:\d+:\d+\)?|<anonymous>\)?|\(native\))$/;

function statusOf(error: Error): string | undefined {
  const candidate = error as {
    getStatus?: () => unknown;
    status?: unknown;
    statusCode?: unknown;
  };
  const status =
    typeof candidate.getStatus === 'function'
      ? candidate.getStatus()
      : (candidate.status ?? candidate.statusCode);
  return Number.isInteger(status) ? String(status) : undefined;
}

function codeOf(error: Error): string | undefined {
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'number') return String(code);
  // Codes are identifiers (P2002, ECONNREFUSED): anything else is not one.
  return typeof code === 'string' && /^[\w.-]{1,40}$/.test(code)
    ? code
    : undefined;
}
