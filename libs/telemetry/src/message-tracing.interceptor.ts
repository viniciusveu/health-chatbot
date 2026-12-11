import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { RmqContext } from '@nestjs/microservices';
import {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  context,
  trace,
  type Attributes,
} from '@opentelemetry/api';
import { Observable } from 'rxjs';
import { describeError } from '@app/shared/helpers';

const tracer = trace.getTracer('@app/telemetry');

/**
 * Wraps each RabbitMQ message a handler processes in a CONSUMER span, so the
 * queries and calls it makes (SQL, the LLM, Twilio, HubSpot) are traced:
 * outside a trace they are not (see instrumentations.ts). The span ends when
 * the handler is done, after it settled the message.
 *
 * Each message starts a trace of its own for now.
 *
 * The span holds the queue, the pattern and the event id, never the
 * payload, and a failure is recorded by its error class and code only:
 * messages carry patients' data.
 */
@Injectable()
export class MessageTracingInterceptor implements NestInterceptor {
  intercept(
    executionContext: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    if (executionContext.getType() !== 'rpc') {
      return next.handle();
    }
    const rpc = executionContext.switchToRpc();
    const message = rpc.getContext<RmqContext>();
    const queue: string = message.getMessage()?.fields?.routingKey ?? '';

    const span = tracer.startSpan(
      `process ${queue}`,
      {
        kind: SpanKind.CONSUMER,
        attributes: messageAttributes(
          queue,
          message.getPattern(),
          rpc.getData(),
        ),
      },
      ROOT_CONTEXT,
    );
    const inSpan = trace.setSpan(ROOT_CONTEXT, span);

    return new Observable((subscriber) => {
      // The handler runs when this subscribes: inside the span, so does
      // everything it awaits.
      const subscription = context.with(inSpan, () =>
        next.handle().subscribe({
          next: (value) => subscriber.next(value),
          error: (error: unknown) => {
            span.setAttribute('error.type', errorType(error));
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: describeError(error),
            });
            span.end();
            subscriber.error(error);
          },
          complete: () => {
            span.end();
            subscriber.complete();
          },
        }),
      );
      return () => subscription.unsubscribe();
    });
  }
}

function messageAttributes(
  queue: string,
  pattern: string,
  data: unknown,
): Attributes {
  const eventId = (data as { eventId?: unknown } | undefined)?.eventId;
  return {
    'messaging.system': 'rabbitmq',
    'messaging.operation.type': 'process',
    'messaging.destination.name': queue,
    'chatbot.message.pattern': pattern,
    ...(Number.isInteger(eventId)
      ? { 'chatbot.event.id': eventId as number }
      : {}),
  };
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}
