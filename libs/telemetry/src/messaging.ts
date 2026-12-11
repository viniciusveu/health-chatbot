import {
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
} from '@opentelemetry/api';
import { describeError } from '@app/shared/helpers';

/** The tracer of the spans this code starts itself */
export const tracer = trace.getTracer('@app/telemetry');

/**
 * What a messaging span holds: the queue and the pattern (and, from the
 * callers, ids). Never the payload: messages carry patients' data.
 */
export function messagingAttributes(
  operation: 'send' | 'process',
  queue: string,
  pattern: string,
): Attributes {
  return {
    'messaging.system': 'rabbitmq',
    'messaging.operation.type': operation,
    'messaging.destination.name': queue,
    'chatbot.message.pattern': pattern,
  };
}

/**
 * Marks the span as failed, by the error's class and code only: an error's
 * message can quote patients' data.
 */
export function recordFailure(span: Span, error: unknown): void {
  span.setAttribute(
    'error.type',
    error instanceof Error ? error.constructor.name : typeof error,
  );
  span.setStatus({ code: SpanStatusCode.ERROR, message: describeError(error) });
}
