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

/** Opens a RabbitMQ connection that reconnects by itself (injectable for tests) */
export type AmqpConnect = (urls: string[]) => AmqpConnectionManager;
export const AMQP_CONNECT = 'AMQP_CONNECT';
export const DEAD_LETTER_SOURCE = 'DEAD_LETTER_SOURCE';

/**
 * Declares the dead-letter queue of the queue this service consumes.
 *
 * Every queue sends its dead letters (expired or rejected messages) to
 * `<queue>.dlq` (see generateQueueOptions), but RabbitMQ drops a dead letter
 * whose route leads to no queue, and Nest declares only the queue it
 * consumes. So this declares the other one, again on every reconnect, in
 * case the broker lost it.
 */
@Injectable()
export class DeadLetterQueue
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DeadLetterQueue.name);
  private connection?: AmqpConnectionManager;

  constructor(
    @Inject(DEAD_LETTER_SOURCE) private readonly queue: string,
    @Inject(AMQP_CONNECT) private readonly connect: AmqpConnect,
  ) {}

  onApplicationBootstrap(): void {
    const name = deadLetterQueueOf(this.queue);
    // Does not wait for the broker: the service starts while it is down, as
    // Nest's consumer does, and the queue is declared once it is back.
    this.connection = this.connect([rabbitMqUrl()]);
    this.connection
      .createChannel({
        name,
        confirm: false,
        setup: async (channel: Channel) => {
          await channel.assertQueue(name, { durable: true });
          this.logger.log(`Dead letters of ${this.queue} go to ${name}`);
        },
      })
      // Without a listener, a failed setup would crash the process.
      .on('error', (error: unknown) =>
        this.logger.error(
          `Could not declare ${name} (${describeError(error)})`,
        ),
      );
  }

  async onModuleDestroy(): Promise<void> {
    await this.connection?.close();
  }
}

@Module({})
export class DeadLetterQueueModule {
  /** For the app that consumes `queue` */
  static forQueue(queue: string): DynamicModule {
    return {
      module: DeadLetterQueueModule,
      providers: [
        { provide: DEAD_LETTER_SOURCE, useValue: queue },
        { provide: AMQP_CONNECT, useValue: connect },
        DeadLetterQueue,
      ],
    };
  }
}
