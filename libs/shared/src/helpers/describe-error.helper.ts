/**
 * Names an error for a log line: its class, plus its HTTP status and error
 * code when it has them, e.g. `RestException 400 21211` or
 * `PrismaClientKnownRequestError P2002`, then the same for its `cause`:
 * `Error <- PrismaClientInitializationError P1001`. Never its message, which
 * can quote the input: a Prisma error lists the values it was given, a
 * Twilio error the phone number, a JSON parse error the request body. The
 * full error belongs in MessageLog, next to the event it failed.
 */
export function describeError(error: unknown): string {
  const names: string[] = [];
  let current = error;
  // A short chain: causes can be circular.
  for (let depth = 0; depth < 4; depth++) {
    names.push(nameOf(current));
    const cause = causeOf(current);
    if (cause === undefined) break;
    current = cause;
  }
  return names.join(' <- ');
}

/**
 * An Error's cause, or the error a plain object wraps: amqp-connection-manager
 * reports a lost connection as `{ err, url }`, and the Nest RabbitMQ client
 * rejects with that object.
 */
function causeOf(error: unknown): unknown {
  if (error instanceof Error) return error.cause;
  if (typeof error === 'object' && error !== null && 'err' in error) {
    return (error as { err: unknown }).err;
  }
  return undefined;
}

/**
 * The stack frames without the message lines above them: they show where
 * an error came from without what it said.
 */
export function stackFrames(error: unknown): string | undefined {
  if (!(error instanceof Error) || !error.stack) return undefined;
  const lines = error.stack.split('\n');
  // The message ends where the first unmistakable frame starts; after it,
  // every `at` line is a frame, `at async Promise.all (index 0)` included.
  const first = lines.findIndex((line) => V8_FRAME.test(line));
  if (first === -1) return undefined;
  return lines
    .slice(first)
    .filter((line) => line.startsWith('    at '))
    .join('\n');
}

/** `    at fn (file.ts:12:5)`, `    at file.ts:12:5`, `    at <anonymous>`. */
const V8_FRAME = /^ {4}at .*(:\d+:\d+\)?|<anonymous>\)?|\(native\))$/;

function nameOf(error: unknown): string {
  if (!(error instanceof Error)) {
    return error === null ? 'null' : typeof error;
  }
  const details = [statusOf(error), codeOf(error)].filter(Boolean);
  return [error.constructor.name, ...details].join(' ');
}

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
