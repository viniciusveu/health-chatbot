import type { CallHandler, ExecutionContext } from '@nestjs/common';
import {
  SpanKind,
  SpanStatusCode,
  context,
  propagation,
  trace,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { defer, lastValueFrom } from 'rxjs';
import { MessageTracingInterceptor } from './message-tracing.interceptor';

const exporter = new InMemorySpanExporter();

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(
    new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    }),
  );
});
afterAll(() => {
  trace.disable();
  propagation.disable();
  context.disable();
});
beforeEach(() => exporter.reset());

const payload = { eventId: 7, From: 'whatsapp:+5511999990000', Body: 'sim' };

/** A RabbitMQ delivery as Nest hands it to interceptors */
function rabbitMqContext(
  data: unknown = payload,
  headers: Record<string, unknown> = {},
): ExecutionContext {
  const rmq = {
    getPattern: () => 'message-received',
    getMessage: () => ({
      fields: { routingKey: 'chatbot_queue' },
      properties: { headers },
    }),
  };
  return {
    getType: () => 'rpc',
    switchToRpc: () => ({ getContext: () => rmq, getData: () => data }),
  } as unknown as ExecutionContext;
}

/** A handler, run when the interceptor subscribes, as Nest does */
const handler = (run: () => Promise<unknown>): CallHandler => ({
  handle: () => defer(run),
});

describe('MessageTracingInterceptor', () => {
  const interceptor = new MessageTracingInterceptor();

  it('runs the handler inside a CONSUMER span, which ends when it is done', async () => {
    let activeInHandler: string | undefined;
    await lastValueFrom(
      interceptor.intercept(
        rabbitMqContext(),
        handler(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          // What the pg, http and undici instrumentations will see
          activeInHandler = trace.getActiveSpan()?.spanContext().spanId;
          expect(exporter.getFinishedSpans()).toHaveLength(0);
        }),
      ),
      { defaultValue: undefined },
    );

    const [span] = exporter.getFinishedSpans();
    expect(span.name).toBe('process chatbot_queue');
    expect(span.kind).toBe(SpanKind.CONSUMER);
    expect(span.parentSpanContext).toBeUndefined();
    expect(activeInHandler).toBe(span.spanContext().spanId);
    expect(span.attributes).toEqual({
      'messaging.system': 'rabbitmq',
      'messaging.operation.type': 'process',
      'messaging.operation.name': 'process',
      'messaging.destination.name': 'chatbot_queue',
      'messaging.rabbitmq.destination.routing_key': 'chatbot_queue',
      'chatbot.message.pattern': 'message-received',
      'chatbot.event.id': 7,
    });
  });

  it('continues the trace in the message headers, set by the outbox relay', async () => {
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    const sendSpanId = '00f067aa0ba902b7';

    await lastValueFrom(
      interceptor.intercept(
        rabbitMqContext(payload, {
          traceparent: `00-${traceId}-${sendSpanId}-01`,
          'claim-retries': 2,
        }),
        handler(async () => undefined),
      ),
      { defaultValue: undefined },
    );

    const [span] = exporter.getFinishedSpans();
    expect(span.spanContext().traceId).toBe(traceId);
    expect(span.parentSpanContext?.spanId).toBe(sendSpanId);
  });

  it('records a failure by its class and code only, and passes it on', async () => {
    const failure = Object.assign(
      new Error('duplicate key for whatsapp:+5511999990000'),
      { code: 'P2002' },
    );

    await expect(
      lastValueFrom(
        interceptor.intercept(
          rabbitMqContext(),
          handler(() => Promise.reject(failure)),
        ),
      ),
    ).rejects.toBe(failure);

    const [span] = exporter.getFinishedSpans();
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.status.message).not.toContain('5511999990000');
    expect(span.attributes['error.type']).toBe('Error P2002');
    expect(span.events).toEqual([]);
  });

  it('leaves out an event id that is not an integer', async () => {
    await lastValueFrom(
      interceptor.intercept(
        rabbitMqContext({ eventId: 'whatsapp:+5511999990000' }),
        handler(async () => undefined),
      ),
      { defaultValue: undefined },
    );

    const [span] = exporter.getFinishedSpans();
    expect(span.attributes).not.toHaveProperty('chatbot.event.id');
  });

  it('leaves HTTP requests to the HTTP instrumentation', async () => {
    const http = { getType: () => 'http' } as unknown as ExecutionContext;

    await lastValueFrom(
      interceptor.intercept(
        http,
        handler(async () => 'ok'),
      ),
    );

    expect(exporter.getFinishedSpans()).toEqual([]);
  });
});
