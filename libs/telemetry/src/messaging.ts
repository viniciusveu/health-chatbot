import {
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
  type Tracer,
} from '@opentelemetry/api';
import { describeError } from '@app/shared/helpers';

/**
 * The tracer of the spans this code starts itself. Looked up on each use: a
 * tracer kept from before the SDK started would stay a no-op.
 */
export function tracer(): Tracer {
  return trace.getTracer('@app/telemetry');
}

/**
 * What a messaging span holds, after the messaging semantic conventions:
 * the queue (also the routing key, on the default exchange) and the
 * pattern, plus the ids the callers add. Never the payload: messages carry
 * patients' data.
 */
export function messagingAttributes(
  operation: 'send' | 'process',
  queue: string,
  pattern: string,
): Attributes {
  return {
    'messaging.system': 'rabbitmq',
    'messaging.operation.type': operation,
    'messaging.operation.name': operation,
    'messaging.destination.name': queue,
    'messaging.rabbitmq.destination.routing_key': queue,
    'chatbot.message.pattern': pattern,
  };
}

/**
 * Marks the span as failed, by the error's class and code only (see
 * describeError): an error's message can quote patients' data.
 */
export function recordFailure(span: Span, error: unknown): void {
  const description = describeError(error);
  // The first named error of the chain: amqp-connection-manager rejects with
  // a plain object that wraps the error.
  const type =
    description.split(' <- ').find((name) => name !== 'object') ?? 'object';
  span.setAttribute('error.type', type);
  span.setStatus({ code: SpanStatusCode.ERROR, message: description });
}
