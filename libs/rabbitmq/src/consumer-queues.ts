import {
  DynamicModule,
  Inject,
  Injectable,
  Logger,
  Module,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { connect, type AmqpConnectionManager } from 'amqp-connection-manager';
import type { Channel } from 'amqplib';
import {
  deadLetterQueueOf,
  describeError,
  rabbitMqUrl,
} from '@app/shared/helpers';
import { retryQueueOf } from './consumer';

/** Opens a RabbitMQ connection that reconnects by itself (injectable for tests) */
export type AmqpConnect = (urls: string[]) => AmqpConnectionManager;
export const AMQP_CONNECT = 'AMQP_CONNECT';
export const CONSUMED_QUEUE = 'CONSUMED_QUEUE';

/**
 * Declares the two queues that serve the queue this service consumes,
 * again on every reconnect, in case the broker lost them:
 *
 * - `<queue>.dlq` keeps its dead letters: messages that expired, failed or
 *   cannot be handled. Every queue routes them there (generateQueueOptions),
 *   but RabbitMQ drops a dead letter whose route leads to no queue, and
 *   Nest declares only the queue it consumes.
 * - `<queue>.retry` holds a message for a while, then dead-letters it back
 *   into `<queue>` (see retryLater).
 */
@Injectable()
export class ConsumerQueues implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ConsumerQueues.name);
  private connection?: AmqpConnectionManager;

  constructor(
    @Inject(CONSUMED_QUEUE) private readonly queue: string,
    @Inject(AMQP_CONNECT) private readonly connect: AmqpConnect,
  ) {}

  onApplicationBootstrap(): void {
    const deadLetters = deadLetterQueueOf(this.queue);
    const retries = retryQueueOf(this.queue);
    // Does not wait for the broker: the service starts while it is down, as
    // Nest's consumer does, and the queues are declared once it is back.
    this.connection = this.connect([rabbitMqUrl()]);
    this.connection
      .createChannel({
        name: `${this.queue} topology`,
        confirm: false,
        setup: async (channel: Channel) => {
          await channel.assertQueue(deadLetters, { durable: true });
          await channel.assertQueue(retries, {
            durable: true,
            arguments: {
              'x-dead-letter-exchange': '',
              'x-dead-letter-routing-key': this.queue,
            },
          });
          this.logger.log(
            `${this.queue}: dead letters go to ${deadLetters}, retries wait in ${retries}`,
          );
        },
      })
      // Without a listener, a failed setup would crash the process.
      .on('error', (error: unknown) =>
        this.logger.error(
          `Could not declare the queues of ${this.queue} (${describeError(error)})`,
        ),
      );
  }

  async onModuleDestroy(): Promise<void> {
    await this.connection?.close();
  }
}

@Module({})
export class ConsumerQueuesModule {
  /** For the app that consumes `queue` */
  static forQueue(queue: string): DynamicModule {
    return {
      module: ConsumerQueuesModule,
      providers: [
        { provide: CONSUMED_QUEUE, useValue: queue },
        { provide: AMQP_CONNECT, useValue: connect },
        ConsumerQueues,
      ],
    };
  }
}
