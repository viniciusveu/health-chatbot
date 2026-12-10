import {
  Inject,
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom } from 'rxjs';
import { describeError, stackFrames } from '@app/shared/helpers';

@Injectable()
export class QueueClient implements OnModuleInit, OnModuleDestroy {
  constructor(@Inject('QUEUE_CLIENT') private readonly client: ClientProxy) {}

  async onModuleInit() {
    await this.client.connect();
  }

  async emit(pattern: string, data: any): Promise<void> {
    try {
      // Not the payload: it carries patients' numbers and messages.
      const eventId = data?.eventId;
      Logger.log(
        eventId === undefined
          ? `📤 Emitting pattern "${pattern}"`
          : `📤 Emitting pattern "${pattern}" (event ${eventId})`,
      );

      // emit() returns an Observable that completes once RabbitMQ confirms
      // the publish. Awaiting it surfaces broker errors to the caller
      // instead of dropping the event silently.
      await lastValueFrom(this.client.emit(pattern, data), {
        defaultValue: undefined,
      });
    } catch (error) {
      Logger.error(
        `❌ Error emitting "${pattern}" to the queue: ${describeError(error)}`,
        stackFrames(error),
      );
      throw error;
    }
  }

  async onModuleDestroy() {
    await this.client.close();
  }
}
