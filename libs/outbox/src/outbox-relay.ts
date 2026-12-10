import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom, timeout } from 'rxjs';
import type {
  OutboxRepositoryInterface,
  PendingOutboxMessage,
  RelayBatchResult,
} from '@app/database';
import { describeError, stackFrames } from '@app/shared/helpers';

/** Builds the RabbitMQ client for a queue (injectable for tests). */
export type OutboxClientFactory = (queue: string) => ClientProxy;
export const OUTBOX_CLIENT_FACTORY = 'OUTBOX_CLIENT_FACTORY';

export const OUTBOX_RELAY = {
  /** Messages per transaction */
  batchSize: 20,
  /** Pause between passes when nothing nudged the relay */
  pollIntervalMs: 500,
  /**
   * How long a publish may wait for the broker's confirmation. While the
   * broker is down the client holds publishes until it reconnects, so
   * without a limit a pass would hang instead of failing and retrying.
   */
  publishTimeoutMs: 5_000,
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
 * published about data that was rolled back. This relay then publishes them
 * in order and marks each one as published.
 *
 * Delivery is at least once: if the broker took a message but its
 * confirmation was lost, the message is published again later. Consumers
 * deduplicate (LoggingService.claimEvent).
 */
@Injectable()
export class OutboxRelay
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly clients = new Map<string, ClientProxy>();
  private timer?: NodeJS.Timeout;
  private pass?: Promise<void>;
  /** Polling: from startup until shutdown */
  private running = false;
  private shuttingDown = false;
  private nudged = false;
  private nextCleanupAt = 0;

  constructor(
    @Inject('OutboxRepository')
    private readonly outbox: OutboxRepositoryInterface,
    @Inject(OUTBOX_CLIENT_FACTORY)
    private readonly createClient: OutboxClientFactory,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.DB_TYPE !== 'prisma') {
      this.logger.warn(
        'Outbox relay not started: it needs DB_TYPE=prisma (Postgres).',
      );
      return;
    }
    this.running = true;
    this.schedule(0);
  }

  async onApplicationShutdown(): Promise<void> {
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
      let result: RelayBatchResult;
      do {
        result = await this.outbox.relayBatch(
          OUTBOX_RELAY.batchSize,
          (message) => this.publish(message),
          outboxRetryDelayMs,
          describeError,
        );
        if (result.failed) {
          const { message, error, retryAt } = result.failed;
          // The payload is left out: it carries patients' data.
          this.logger.warn(
            `Outbox message ${message.id} ("${message.pattern}" to ${message.queue}) ` +
              `not published, attempt ${message.attempts + 1}, ` +
              `next at ${retryAt.toISOString()} (${describeError(error)})`,
          );
        }
      } while (
        !this.shuttingDown &&
        !result.failed &&
        result.published === OUTBOX_RELAY.batchSize
      );

      await this.cleanUpIfDue();
    } catch (error) {
      this.logger.error(
        `Outbox pass failed (${describeError(error)})`,
        stackFrames(error),
      );
    }
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.pass = this.runPass().finally(() => {
        this.pass = undefined;
        if (this.running) {
          this.schedule(this.nudged ? 0 : OUTBOX_RELAY.pollIntervalMs);
          this.nudged = false;
        }
      });
    }, delayMs);
  }

  private async publish(message: PendingOutboxMessage): Promise<void> {
    const client = this.clientFor(message.queue);
    try {
      await lastValueFrom(
        client
          .emit(message.pattern, message.payload)
          .pipe(timeout(OUTBOX_RELAY.publishTimeoutMs)),
        { defaultValue: undefined },
      );
    } catch (error) {
      // The client may still hold this publish, to send it once it
      // reconnects. Closing it drops the publish, so the message goes out
      // once, on its retry, and not twice. The next publish gets a new client.
      this.clients.delete(message.queue);
      void this.close(client);
      throw error;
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
    const deleted = await this.outbox.deletePublishedBefore(
      new Date(Date.now() - OUTBOX_RELAY.retentionMs),
    );
    if (deleted > 0) {
      this.logger.log(`Deleted ${deleted} published outbox messages`);
    }
  }
}
