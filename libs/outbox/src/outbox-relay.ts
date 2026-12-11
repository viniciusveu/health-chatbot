import { AsyncLocalStorage } from 'node:async_hooks';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ClientProxy, RmqRecordBuilder } from '@nestjs/microservices';
import { ROOT_CONTEXT, SpanKind, trace } from '@opentelemetry/api';
import { lastValueFrom, timeout } from 'rxjs';
import type {
  OutboxRepositoryInterface,
  PendingOutboxMessage,
} from '@app/database';
import { describeError, stackFrames } from '@app/shared/helpers';
import {
  messagingAttributes,
  recordFailure,
  tracer,
} from '@app/telemetry/messaging';
import { contextFromHeaders, traceHeadersOf } from '@app/telemetry/propagation';

/** Builds the RabbitMQ client for a queue (injectable for tests). */
export type OutboxClientFactory = (queue: string) => ClientProxy;
export const OUTBOX_CLIENT_FACTORY = 'OUTBOX_CLIENT_FACTORY';

export const OUTBOX_RELAY = {
  /** Messages claimed at a time */
  batchSize: 20,
  /** Pause between passes when nothing nudged the relay */
  pollIntervalMs: 500,
  /**
   * How long a publish may wait for the broker's confirmation. While the
   * broker is down the client holds publishes until it reconnects, so
   * without a limit a pass would hang instead of failing and retrying.
   */
  publishTimeoutMs: 5_000,
  /**
   * How long claimed messages stay hidden from other relays. Longer than the
   * slowest possible batch (batchSize publishes that each take almost
   * publishTimeoutMs), so no message is claimed twice while it is being
   * published; also how long the messages of a relay that died wait.
   */
  leaseMs: 2 * 60 * 1000,
  /** Published messages are kept this long, for troubleshooting */
  retentionMs: 7 * 24 * 60 * 60 * 1000,
  cleanupIntervalMs: 60 * 60 * 1000,
};

/** Exponential backoff for a message that failed: 1 s, 2 s, 4 s ... 5 min. */
export function outboxRetryDelayMs(attempts: number): number {
  return Math.min(1_000 * 2 ** (attempts - 1), 5 * 60 * 1000);
}

/**
 * Publishes the messages saved in the outbox table to RabbitMQ.
 *
 * A service saves the messages it means to publish in the same transaction
 * as its own data (see LoggingService.eventReceived), so a crash or a broker
 * outage can no longer leave an event saved but never published, or
 * published about data that was rolled back. This relay then claims due
 * messages in id order, publishes them and marks each one as published. A
 * message that fails is retried with backoff, so the order is not strict
 * across retries.
 *
 * Delivery is at least once: if the broker took a message but its
 * confirmation was lost, the message is published again later. Consumers
 * deduplicate (LoggingService.claimEvent).
 */
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly clients = new Map<string, ClientProxy>();
  private timer?: NodeJS.Timeout;
  private pass?: Promise<void>;
  /** Polling: from startup until shutdown */
  private running = false;
  private shuttingDown = false;
  private nudged = false;
  private nextCleanupAt = 0;
  /**
   * Runs a function in the async context the relay was created in, at
   * startup: in no request's trace, and with no request's state (see
   * schedule).
   */
  private readonly inRelayContext = AsyncLocalStorage.snapshot();

  constructor(
    @Inject('OutboxRepository')
    private readonly outbox: OutboxRepositoryInterface,
    @Inject(OUTBOX_CLIENT_FACTORY)
    private readonly createClient: OutboxClientFactory,
  ) {
    // Fails at startup rather than on every event.
    if (process.env.DB_TYPE !== 'prisma') {
      throw new Error('The outbox relay needs DB_TYPE=prisma (Postgres).');
    }
  }

  onApplicationBootstrap(): void {
    this.running = true;
    this.schedule(0);
  }

  /**
   * Stops before the database closes: Nest destroys a module before the
   * modules it imports, so this runs before PrismaService disconnects.
   */
  async onModuleDestroy(): Promise<void> {
    this.running = false;
    this.shuttingDown = true;
    clearTimeout(this.timer);
    // Lets the current pass finish, so no row is left half recorded.
    await this.pass;
    await Promise.all(
      [...this.clients.values()].map((client) => this.close(client)),
    );
    this.clients.clear();
  }

  /**
   * Runs a pass now instead of at the next poll. Call it after committing a
   * message someone is waiting for.
   */
  nudge(): void {
    if (!this.running) {
      return;
    }
    if (this.pass) {
      // The pass may have read the table before the commit: run another.
      this.nudged = true;
    } else {
      this.schedule(0);
    }
  }

  /** Publishes due messages, batch after batch, until none is left or one fails. */
  async runPass(): Promise<void> {
    try {
      let batch: { claimed: number; completed: boolean };
      do {
        batch = await this.relayBatch();
      } while (
        batch.completed &&
        batch.claimed === OUTBOX_RELAY.batchSize &&
        !this.shuttingDown
      );

      await this.cleanUpIfDue();
    } catch (error) {
      this.logger.error(
        `Outbox pass failed (${describeError(error)})`,
        stackFrames(error),
      );
    }
  }

  /**
   * Claims a batch and publishes it in order. Stops at the first failed
   * publish: the broker is most likely down, and the next messages would
   * only wait for the same timeout.
   */
  private async relayBatch(): Promise<{ claimed: number; completed: boolean }> {
    const due = await this.outbox.claimDue(
      OUTBOX_RELAY.batchSize,
      OUTBOX_RELAY.leaseMs,
    );
    // The first message not attempted yet
    let next = 0;

    try {
      for (; next < due.length; next++) {
        if (this.shuttingDown) {
          return { claimed: due.length, completed: false };
        }
        const message = due[next];

        try {
          await this.publish(message);
        } catch (error) {
          next++;
          await this.recordFailure(message, error);
          return { claimed: due.length, completed: false };
        }
        await this.outbox.markPublished(message.id);
      }
      return { claimed: due.length, completed: true };
    } finally {
      // Whatever stopped the batch (a failed publish, shutdown, or the
      // database failing in between), the messages it did not get to are
      // due again now instead of when the lease ends.
      if (next < due.length) {
        await this.outbox.release(due.slice(next)).catch((error) => {
          this.logger.warn(
            `Releasing ${due.length - next} outbox messages failed (${describeError(error)}); they are due again when their lease ends`,
          );
        });
      }
    }
  }

  private async recordFailure(
    message: PendingOutboxMessage,
    error: unknown,
  ): Promise<void> {
    const attempt = message.attempts + 1;
    const retryAt = await this.outbox.markFailed(
      message,
      outboxRetryDelayMs(attempt),
      describeError(error),
    );
    // The payload is left out: it carries patients' data.
    this.logger.warn(
      `Outbox message ${message.id} ("${message.pattern}" to ${message.queue}) ` +
        `not published, attempt ${attempt}, ` +
        (retryAt
          ? `next at ${retryAt.toISOString()}`
          : 'its lease had already ended') +
        ` (${describeError(error)})`,
    );
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    const pass = () => {
      this.pass = this.runPass().finally(() => {
        this.pass = undefined;
        if (this.running) {
          this.schedule(this.nudged ? 0 : OUTBOX_RELAY.pollIntervalMs);
          this.nudged = false;
        }
      });
    };
    // A timer runs in the async context it was set in, and each pass sets
    // the next one. A pass nudged by a request would otherwise run in that
    // request's context (its trace, its claim), and so would every pass
    // after it, forever.
    this.timer = setTimeout(() => this.inRelayContext(pass), delayMs);
  }

  /**
   * Publishes in a PRODUCER span that continues the trace saved with the
   * message (saveOutbox), and sends that span's context in the message's
   * headers, where the consumer picks it up (MessageTracingInterceptor). So
   * a request, the messages it causes and the work they cause, across
   * services, make one trace. Each attempt is a span of its own.
   */
  private async publish(message: PendingOutboxMessage): Promise<void> {
    const client = this.clientFor(message.queue);
    const span = tracer().startSpan(
      `send ${message.queue}`,
      {
        kind: SpanKind.PRODUCER,
        attributes: {
          ...messagingAttributes('send', message.queue, message.pattern),
          'chatbot.outbox.message.id': message.id,
          'chatbot.outbox.attempt': message.attempts + 1,
        },
      },
      contextFromHeaders(message.traceContext),
    );
    try {
      const record = new RmqRecordBuilder(message.payload)
        .setOptions({
          headers: traceHeadersOf(trace.setSpan(ROOT_CONTEXT, span)),
        })
        .build();
      await lastValueFrom(
        client
          .emit(message.pattern, record)
          .pipe(timeout(OUTBOX_RELAY.publishTimeoutMs)),
        { defaultValue: undefined },
      );
    } catch (error) {
      recordFailure(span, error);
      // The client may still hold this publish, to send it once it
      // reconnects. Closing it drops the publish, so the message goes out
      // once, on its retry, and not twice. The next publish gets a new client.
      this.clients.delete(message.queue);
      void this.close(client);
      throw error;
    } finally {
      span.end();
    }
  }

  private clientFor(queue: string): ClientProxy {
    let client = this.clients.get(queue);
    if (!client) {
      client = this.createClient(queue);
      this.clients.set(queue, client);
    }
    return client;
  }

  private async close(client: ClientProxy): Promise<void> {
    try {
      await client.close();
    } catch (error) {
      this.logger.warn(
        `Closing a queue client failed (${describeError(error)})`,
      );
    }
  }

  private async cleanUpIfDue(): Promise<void> {
    if (Date.now() < this.nextCleanupAt) {
      return;
    }
    this.nextCleanupAt = Date.now() + OUTBOX_RELAY.cleanupIntervalMs;
    const deleted = await this.outbox.deletePublishedOlderThan(
      OUTBOX_RELAY.retentionMs,
    );
    if (deleted > 0) {
      this.logger.log(`Deleted ${deleted} published outbox messages`);
    }
  }
}
