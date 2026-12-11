import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { RmqContext } from '@nestjs/microservices';
import { SpanKind, context, trace } from '@opentelemetry/api';
import { Observable } from 'rxjs';
import { messagingAttributes, recordFailure, tracer } from './messaging';
import { contextFromHeaders } from './propagation';

/**
 * Wraps each RabbitMQ message a handler processes in a CONSUMER span, so the
 * queries and calls it makes (SQL, the LLM, Twilio, HubSpot) are traced:
 * outside a trace they are not (see instrumentations.ts). The span ends when
 * the handler is done, after it settled the message.
 *
 * The span continues the trace in the message's headers, which the outbox
 * relay set (OutboxRelay.publish): the work a message causes joins the
 * trace of the request it came from. A message without them, such as one
 * the Python assistant published, starts a trace of its own.
 *
 * The span holds the queue, the pattern and the event id, never the
 * payload, and a failure is recorded by its error class and code only.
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
    const message = rpc.getContext<RmqContext>().getMessage();
    const queue: string = message?.fields?.routingKey ?? '';
    const eventId = (rpc.getData() as { eventId?: unknown } | undefined)
      ?.eventId;
    const parent = contextFromHeaders(message?.properties?.headers);

    const span = tracer().startSpan(
      `process ${queue}`,
      {
        kind: SpanKind.CONSUMER,
        attributes: {
          ...messagingAttributes(
            'process',
            queue,
            rpc.getContext<RmqContext>().getPattern(),
          ),
          ...(Number.isInteger(eventId)
            ? { 'chatbot.event.id': eventId as number }
            : {}),
        },
      },
      parent,
    );
    const inSpan = trace.setSpan(parent, span);

    return new Observable((subscriber) => {
      // The handler runs when this subscribes: inside the span, so does
      // everything it awaits.
      const subscription = context.with(inSpan, () =>
        next.handle().subscribe({
          next: (value) => subscriber.next(value),
          error: (error: unknown) => {
            recordFailure(span, error);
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
