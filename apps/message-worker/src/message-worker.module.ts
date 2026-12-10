import { Module } from '@nestjs/common';
import { MessageWorkerController } from './message-worker.controller';
import { MessageWorkerService } from './message-worker.service';
import { ConfigModule } from '@nestjs/config';
import { OutboxModule } from '@app/outbox';
import { DeadLetterQueueModule } from '@app/rabbitmq';
import { QueuesEnum } from '@app/shared/enums';
import { LoggingModule } from '@app/logging';
import { TwilioService } from './twilio.service';
import { APP_FILTER } from '@nestjs/core';
import { RedactedExceptionFilter } from '@app/logging/redacted-exception.filter';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    OutboxModule,
    // Keeps the messages this service rejects, and those that expire.
    DeadLetterQueueModule.forQueue(QueuesEnum.MESSAGE_WORKER),
    LoggingModule,
  ],
  controllers: [MessageWorkerController],
  providers: [
    MessageWorkerService,
    TwilioService,
    {
      provide: APP_FILTER,
      useClass: RedactedExceptionFilter,
    },
  ],
})
export class MessageWorkerModule {}
