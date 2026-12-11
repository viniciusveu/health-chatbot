import { Logger } from '@nestjs/common';
import { ClientProxy, RmqRecord } from '@nestjs/microservices';
import {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  TraceFlags,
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
import { NEVER, Subject, of, throwError } from 'rxjs';
import type {
  OutboxRepositoryInterface,
  PendingOutboxMessage,
} from '@app/database';
import { OUTBOX_RELAY, OutboxRelay, outboxRetryDelayMs } from './outbox-relay';

const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
const error = jest
  .spyOn(Logger.prototype, 'error')
  .mockImplementation(() => {});
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

const message = (
  id: number,
  queue = 'chatbot_queue',
): PendingOutboxMessage => ({
  id,
  queue,
  pattern: 'appointment-created',
  payload: { eventId: id, contact: '5511999990000' },
  attempts: 0,
  traceContext: null,
  leaseToken: 'lease-1',
});

/** An outbox that hands out `batches`, one per claim. */
function buildOutbox(batches: PendingOutboxMessage[][]) {
  return {
    claimDue: jest.fn(async () => batches.shift() ?? []),
    markPublished: jest.fn().mockResolvedValue(undefined),
    markFailed: jest
      .fn()
      .mockResolvedValue(new Date('2026-12-10T12:00:01.000Z')),
    release: jest.fn().mockResolvedValue(undefined),
    deletePublishedOlderThan: jest.fn().mockResolvedValue(0),
  } satisfies OutboxRepositoryInterface;
}

function buildClient(emit = jest.fn().mockReturnValue(of(undefined))) {
  return { emit, close: jest.fn().mockResolvedValue(undefined) };
}

function buildRelay(
  outbox: OutboxRepositoryInterface,
  clients: ReturnType<typeof buildClient>[],
) {
  const createClient = jest.fn(() => clients.shift() as unknown as ClientProxy);
  return { relay: new OutboxRelay(outbox, createClient), createClient };
}

describe('OutboxRelay', () => {
  const dbType = process.env.DB_TYPE;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.DB_TYPE = 'prisma';
  });

  afterEach(() => {
    process.env.DB_TYPE = dbType;
    jest.useRealTimers();
  });

  it('backs off exponentially up to five minutes', () => {
    expect([1, 2, 3, 10, 30].map(outboxRetryDelayMs)).toEqual([
      1_000, 2_000, 4_000, 300_000, 300_000,
    ]);
  });

  it('leases a batch for longer than the slowest batch can take', () => {
    expect(OUTBOX_RELAY.batchSize * OUTBOX_RELAY.publishTimeoutMs).toBeLessThan(
      OUTBOX_RELAY.leaseMs,
    );
  });

  it('refuses to start without Prisma, which the outbox needs', () => {
    process.env.DB_TYPE = 'knex';

    expect(() => buildRelay(buildOutbox([]), [])).toThrow(
      'The outbox relay needs DB_TYPE=prisma (Postgres).',
    );
  });

  describe('runPass', () => {
    it('claims a batch, publishes each message with its pattern and marks it', async () => {
      const outbox = buildOutbox([
        [message(1), message(2, 'integrations_queue'), message(3)],
      ]);
      const chatbot = buildClient();
      const integrations = buildClient();
      const { relay, createClient } = buildRelay(outbox, [
        chatbot,
        integrations,
      ]);

      await relay.runPass();

      expect(outbox.claimDue).toHaveBeenCalledWith(
        OUTBOX_RELAY.batchSize,
        OUTBOX_RELAY.leaseMs,
      );
      expect(createClient.mock.calls).toEqual([
        ['chatbot_queue'],
        ['integrations_queue'],
      ]);
      expect(chatbot.emit).toHaveBeenCalledTimes(2);
      expect(chatbot.emit).toHaveBeenCalledWith(
        'appointment-created',
        expect.objectContaining({ data: message(1).payload }),
      );
      expect(integrations.emit).toHaveBeenCalledTimes(1);
      expect(outbox.markPublished.mock.calls).toEqual([[1], [2], [3]]);
    });

    it('keeps going while batches come back full', async () => {
      const full = Array.from({ length: OUTBOX_RELAY.batchSize }, (_, i) =>
        message(i + 1),
      );
      const outbox = buildOutbox([full, [message(99)]]);
      const { relay } = buildRelay(outbox, [buildClient()]);

      await relay.runPass();

      expect(outbox.claimDue).toHaveBeenCalledTimes(2);
    });

    it('stops at a failed publish, schedules a retry and releases the rest', async () => {
      const outbox = buildOutbox([[message(1), message(2), message(3)]]);
      const failing = buildClient(
        jest
          .fn()
          .mockReturnValueOnce(of(undefined))
          .mockReturnValueOnce(throwError(() => new Error('nack'))),
      );
      const { relay } = buildRelay(outbox, [failing]);

      await relay.runPass();

      expect(outbox.markPublished.mock.calls).toEqual([[1]]);
      expect(outbox.markFailed).toHaveBeenCalledWith(
        message(2),
        1_000,
        'Error',
      );
      expect(outbox.release).toHaveBeenCalledWith([message(3)]);
      expect(outbox.claimDue).toHaveBeenCalledTimes(1);
      const logged = warn.mock.calls.flat().join('\n');
      expect(logged).toContain(
        'Outbox message 2 ("appointment-created" to chatbot_queue) not published, attempt 1, next at 2026-12-10T12:00:01.000Z (Error)',
      );
      expect(logged).not.toContain('5511999990000');
    });

    it('says so when the claim had expired before the failure was recorded', async () => {
      const outbox = buildOutbox([[message(1)]]);
      outbox.markFailed.mockResolvedValue(undefined);
      const failing = buildClient(
        jest.fn().mockReturnValue(throwError(() => new Error('nack'))),
      );
      const { relay } = buildRelay(outbox, [failing]);

      await relay.runPass();

      expect(warn.mock.calls.flat().join('\n')).toContain(
        'not published, attempt 1, its lease had already ended (Error)',
      );
    });

    it('releases the rest of the batch when the database fails mid-batch', async () => {
      const outbox = buildOutbox([[message(1), message(2), message(3)]]);
      outbox.markPublished.mockRejectedValueOnce(new Error('ECONNRESET'));
      const { relay } = buildRelay(outbox, [buildClient()]);

      await relay.runPass();

      // Message 1 went out but is not marked: it is published again
      // (consumers skip the copy) instead of waiting for the lease.
      expect(outbox.release).toHaveBeenCalledWith([
        message(1),
        message(2),
        message(3),
      ]);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Outbox pass failed'),
        expect.any(String),
      );
    });

    it('logs a release that fails, leaving the messages to their lease', async () => {
      const outbox = buildOutbox([[message(1), message(2)]]);
      outbox.release.mockRejectedValueOnce(new Error('ECONNRESET'));
      const failing = buildClient(
        jest.fn().mockReturnValue(throwError(() => new Error('nack'))),
      );
      const { relay } = buildRelay(outbox, [failing]);

      await relay.runPass();

      expect(warn.mock.calls.flat().join('\n')).toContain(
        'Releasing 1 outbox messages failed (Error); they are due again when their lease ends',
      );
    });

    it('replaces the client after a failed publish', async () => {
      const outbox = buildOutbox([[message(1)], [message(1)]]);
      const failing = buildClient(
        jest.fn().mockReturnValue(throwError(() => new Error('nack'))),
      );
      const fresh = buildClient();
      const { relay, createClient } = buildRelay(outbox, [failing, fresh]);

      await relay.runPass();
      expect(failing.close).toHaveBeenCalled();

      await relay.runPass();
      expect(createClient).toHaveBeenCalledTimes(2);
      expect(fresh.emit).toHaveBeenCalledTimes(1);
    });

    it('gives up on a publish the broker never confirms', async () => {
      jest.useFakeTimers();
      const outbox = buildOutbox([[message(1)]]);
      const stuck = buildClient(jest.fn().mockReturnValue(NEVER));
      const { relay } = buildRelay(outbox, [stuck]);

      const pass = relay.runPass();
      await jest.advanceTimersByTimeAsync(OUTBOX_RELAY.publishTimeoutMs);
      await pass;

      // rxjs names its TimeoutError class TimeoutErrorImpl.
      expect(outbox.markFailed).toHaveBeenCalledWith(
        message(1),
        1_000,
        'TimeoutErrorImpl',
      );
      expect(outbox.release).not.toHaveBeenCalled();
      expect(stuck.close).toHaveBeenCalled();
    });

    it('logs a pass that fails, for example with the database down', async () => {
      const outbox = buildOutbox([]);
      outbox.claimDue.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const { relay } = buildRelay(outbox, []);

      await expect(relay.runPass()).resolves.toBeUndefined();

      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Outbox pass failed (Error)'),
        expect.any(String),
      );
    });

    it('deletes old published messages at most once an hour', async () => {
      jest.useFakeTimers({ now: new Date('2026-12-10T12:00:00Z') });
      const outbox = buildOutbox([]);
      const { relay } = buildRelay(outbox, []);

      await relay.runPass();
      await relay.runPass();
      expect(outbox.deletePublishedOlderThan).toHaveBeenCalledTimes(1);
      expect(outbox.deletePublishedOlderThan).toHaveBeenCalledWith(
        OUTBOX_RELAY.retentionMs,
      );

      jest.setSystemTime(new Date('2026-12-10T13:00:00Z'));
      await relay.runPass();
      expect(outbox.deletePublishedOlderThan).toHaveBeenCalledTimes(2);
    });
  });

  describe('lifecycle', () => {
    it('polls from startup until shutdown, then closes its clients', async () => {
      jest.useFakeTimers();
      const outbox = buildOutbox([[message(1)]]);
      const client = buildClient();
      const { relay } = buildRelay(outbox, [client]);

      relay.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);
      expect(outbox.claimDue).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(OUTBOX_RELAY.pollIntervalMs);
      expect(outbox.claimDue).toHaveBeenCalledTimes(2);

      await relay.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(OUTBOX_RELAY.pollIntervalMs * 4);
      expect(outbox.claimDue).toHaveBeenCalledTimes(2);
      expect(client.close).toHaveBeenCalled();
    });

    it('on shutdown, finishes the message in flight and releases the rest', async () => {
      jest.useFakeTimers();
      const outbox = buildOutbox([[message(1), message(2), message(3)]]);
      // Completes when the broker confirms the publish.
      const confirmation = new Subject<void>();
      const slow = buildClient(jest.fn().mockReturnValueOnce(confirmation));
      const { relay } = buildRelay(outbox, [slow]);
      relay.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);

      const shutdown = relay.onModuleDestroy();
      confirmation.complete();
      await shutdown;

      expect(outbox.markPublished.mock.calls).toEqual([[1]]);
      expect(outbox.release).toHaveBeenCalledWith([message(2), message(3)]);
      expect(slow.emit).toHaveBeenCalledTimes(1);
    });

    it('does not claim another batch once shutdown has started', async () => {
      jest.useFakeTimers();
      const full = Array.from({ length: OUTBOX_RELAY.batchSize }, (_, i) =>
        message(i + 1),
      );
      const outbox = buildOutbox([full, [message(99)]]);
      // The last message of the batch is still being published...
      const confirmation = new Subject<void>();
      const emit = jest.fn(
        (_pattern, record: RmqRecord<{ eventId: number }>) =>
          record.data.eventId === OUTBOX_RELAY.batchSize
            ? confirmation
            : of(undefined),
      );
      const { relay } = buildRelay(outbox, [buildClient(emit)]);
      relay.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);

      // ...when shutdown starts.
      const shutdown = relay.onModuleDestroy();
      confirmation.complete();
      await shutdown;

      expect(outbox.markPublished).toHaveBeenCalledTimes(
        OUTBOX_RELAY.batchSize,
      );
      expect(outbox.claimDue).toHaveBeenCalledTimes(1);
    });

    it('runs a pass right away when nudged', async () => {
      jest.useFakeTimers();
      const outbox = buildOutbox([]);
      const { relay } = buildRelay(outbox, []);
      relay.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);

      relay.nudge();
      await jest.advanceTimersByTimeAsync(0);

      expect(outbox.claimDue).toHaveBeenCalledTimes(2);
      await relay.onModuleDestroy();
    });

    it('runs one more pass when nudged during a pass', async () => {
      jest.useFakeTimers();
      const outbox = buildOutbox([]);
      let finishClaim: () => void;
      outbox.claimDue.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishClaim = () => resolve([]);
          }),
      );
      const { relay } = buildRelay(outbox, []);
      relay.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);

      relay.nudge();
      finishClaim();
      await jest.advanceTimersByTimeAsync(0);

      expect(outbox.claimDue).toHaveBeenCalledTimes(2);
      await relay.onModuleDestroy();
    });

    it('runs its passes outside the trace of the request that nudged it', async () => {
      // Real timers: a fake timer runs its callback in the test's context,
      // not in the one it was set in, which is what this is about.
      context.setGlobalContextManager(new AsyncLocalStorageContextManager());
      let relay: OutboxRelay | undefined;
      try {
        const outbox = buildOutbox([]);
        const traces: (string | undefined)[] = [];
        outbox.claimDue.mockImplementation(async () => {
          traces.push(trace.getSpanContext(context.active())?.traceId);
          return [];
        });
        relay = buildRelay(outbox, []).relay;
        relay.onApplicationBootstrap();
        await until(() => outbox.claimDue.mock.calls.length === 1);

        const request = trace.setSpanContext(ROOT_CONTEXT, {
          traceId: '0af7651916cd43dd8448eb211c80319c',
          spanId: 'b7ad6b7169203331',
          traceFlags: TraceFlags.SAMPLED,
        });
        context.with(request, () => relay.nudge());
        // The nudged pass, and the poll it schedules
        await until(() => outbox.claimDue.mock.calls.length === 3);

        expect(traces).toEqual([undefined, undefined, undefined]);
      } finally {
        await relay?.onModuleDestroy();
        context.disable();
      }
    });

    it('ignores a nudge before startup', async () => {
      jest.useFakeTimers();
      const outbox = buildOutbox([]);
      const { relay } = buildRelay(outbox, []);

      relay.nudge();
      await jest.advanceTimersByTimeAsync(OUTBOX_RELAY.pollIntervalMs);

      expect(outbox.claimDue).not.toHaveBeenCalled();
    });
  });
  describe('tracing', () => {
    const exporter = new InMemorySpanExporter();
    // A request's trace, as saveOutbox stores it
    const saved = {
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
    };
    const traced = (id: number) => ({
      ...message(id),
      traceContext: {
        traceparent: `00-${saved.traceId}-${saved.spanId}-01`,
      },
    });
    const recordOf = (client: ReturnType<typeof buildClient>) =>
      client.emit.mock.calls[0][1] as RmqRecord;
    const headersOf = (client: ReturnType<typeof buildClient>) =>
      recordOf(client).options?.headers;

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

    it('publishes in a PRODUCER span that continues the trace saved with the message', async () => {
      const client = buildClient();
      const { relay } = buildRelay(buildOutbox([[traced(1)]]), [client]);

      await relay.runPass();

      const [span] = exporter.getFinishedSpans();
      expect(span.name).toBe('send chatbot_queue');
      expect(span.kind).toBe(SpanKind.PRODUCER);
      expect(span.spanContext().traceId).toBe(saved.traceId);
      expect(span.parentSpanContext?.spanId).toBe(saved.spanId);
      expect(span.attributes).toEqual({
        'messaging.system': 'rabbitmq',
        'messaging.operation.type': 'send',
        'messaging.operation.name': 'send',
        'messaging.destination.name': 'chatbot_queue',
        'messaging.rabbitmq.destination.routing_key': 'chatbot_queue',
        'chatbot.message.pattern': 'appointment-created',
        'chatbot.outbox.message.id': 1,
        'chatbot.outbox.attempt': 1,
      });
      // A record, which Nest's client takes apart: the payload goes in the
      // body as before, the options in the AMQP properties.
      expect(recordOf(client)).toBeInstanceOf(RmqRecord);
      expect(recordOf(client).data).toEqual(message(1).payload);
      // The consumer continues from this span.
      expect(headersOf(client)).toEqual({
        traceparent: `00-${saved.traceId}-${span.spanContext().spanId}-01`,
      });
    });

    it('names the error a connection failure wraps', async () => {
      // amqp-connection-manager rejects with a plain object around the error
      const failing = buildClient(
        jest.fn().mockReturnValue(
          throwError(() => ({
            err: Object.assign(new Error('connect ECONNREFUSED'), {
              code: 'ECONNREFUSED',
            }),
            url: 'amqp://rabbitmq',
          })),
        ),
      );
      const { relay } = buildRelay(buildOutbox([[traced(1)]]), [failing]);

      await relay.runPass();

      const [span] = exporter.getFinishedSpans();
      expect(span.attributes['error.type']).toBe('Error ECONNREFUSED');
    });

    it('starts a trace for a message saved outside one', async () => {
      const client = buildClient();
      const { relay } = buildRelay(buildOutbox([[message(1)]]), [client]);

      await relay.runPass();

      const [span] = exporter.getFinishedSpans();
      expect(span.parentSpanContext).toBeUndefined();
      expect(headersOf(client)?.traceparent).toContain(
        span.spanContext().traceId,
      );
    });

    it('marks the span of a failed publish, without the message', async () => {
      const failing = buildClient(
        jest.fn().mockReturnValue(throwError(() => new Error('nack'))),
      );
      const { relay } = buildRelay(buildOutbox([[traced(1)]]), [failing]);

      await relay.runPass();

      const [span] = exporter.getFinishedSpans();
      expect(span.status).toEqual({
        code: SpanStatusCode.ERROR,
        message: 'Error',
      });
      expect(span.attributes['error.type']).toBe('Error');
      expect(
        JSON.stringify([span.attributes, span.events, span.status]),
      ).not.toContain('5511999990000');
    });
  });
});

/** Waits for `condition`, checking every 10 ms, for up to 2 s. */
async function until(condition: () => boolean): Promise<void> {
  for (let waited = 0; !condition(); waited += 10) {
    if (waited >= 2_000) {
      throw new Error('Timed out waiting for the relay');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
