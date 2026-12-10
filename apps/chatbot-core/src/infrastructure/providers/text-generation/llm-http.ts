import { retryWithBackoff, type RetryOptions } from '@app/shared/helpers';

const ERROR_SUMMARY_LENGTH = 300;

/** A failed call to an LLM API. `retryable` marks rate limits, outages and timeouts. */
export class LlmHttpError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'LlmHttpError';
  }
}

export interface LlmRequest {
  /** Used in error messages, e.g. "Gemini gemini-3.5-flash-lite". */
  label: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  retry?: Partial<RetryOptions>;
}

const DEFAULT_RETRY: RetryOptions = {
  retries: 2,
  baseDelayMs: 500,
  maxDelayMs: 4_000,
  shouldRetry: (error) => error instanceof LlmHttpError && error.retryable,
};

/**
 * POSTs JSON to an LLM API and returns the parsed response. Rate limits
 * (429), server errors (5xx, including Anthropic's 529 "overloaded") and
 * timeouts are retried with exponential backoff, so a short provider hiccup
 * does not cost a patient message. Other errors fail at once.
 */
export function postLlmJson<T>(request: LlmRequest): Promise<T> {
  return retryWithBackoff(() => postOnce<T>(request), {
    ...DEFAULT_RETRY,
    ...request.retry,
  });
}

async function postOnce<T>(request: LlmRequest): Promise<T> {
  let response: Response;
  try {
    response = await fetch(request.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...request.headers },
      body: JSON.stringify(request.body),
      signal: AbortSignal.timeout(request.timeoutMs),
    });
  } catch (error) {
    // Timeout or network failure: worth another attempt.
    throw new LlmHttpError(
      `${request.label} request failed: ${error}`,
      undefined,
      true,
    );
  }

  if (!response.ok) {
    const status = response.status;
    throw new LlmHttpError(
      `${request.label} responded ${status}: ${await errorSummary(response)}`,
      status,
      status === 429 || status >= 500,
    );
  }

  return (await response.json()) as T;
}

/**
 * The provider's own error message when the body is the usual
 * `{"error": {"message": ...}}`, otherwise the start of the body. Keeps
 * multi-kilobyte HTML error pages out of the event log.
 */
async function errorSummary(response: Response): Promise<string> {
  const body = await response.text().catch(() => '');
  try {
    const message = (JSON.parse(body) as { error?: { message?: unknown } })
      .error?.message;
    if (typeof message === 'string' && message) {
      return message.slice(0, ERROR_SUMMARY_LENGTH);
    }
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return body.replace(/\s+/g, ' ').trim().slice(0, ERROR_SUMMARY_LENGTH);
}
