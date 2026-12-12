import { Module } from '@nestjs/common';
import { MessageWorkerController } from './message-worker.controller';
import { MessageWorkerService } from './message-worker.service';
import { ConfigModule } from '@nestjs/config';
import { OutboxModule } from '@app/outbox';
import { ConsumerQueuesModule } from '@app/rabbitmq';
import { QueuesEnum } from '@app/shared/enums';
import { LoggingModule } from '@app/logging';
import { TwilioService } from './twilio.service';
import { DeliveryStatusService } from './delivery-status.service';
import { DatabaseModule } from '@app/database';
import { APP_FILTER } from '@nestjs/core';
import { RedactedExceptionFilter } from '@app/logging/redacted-exception.filter';
import { TelemetryModule } from '@app/telemetry';

@Module({
  imports: [
    // Sends the last spans before the process exits.
    TelemetryModule,
    ConfigModule.forRoot({ isGlobal: true }),
    OutboxModule,
    // The dead-letter and retry queues of the queue it consumes.
    ConsumerQueuesModule.forQueue(QueuesEnum.MESSAGE_WORKER),
    LoggingModule,
    // The delivery status the provider reports (MessageDeliveryRepository)
    DatabaseModule,
  ],
  controllers: [MessageWorkerController],
  providers: [
    MessageWorkerService,
    TwilioService,
    DeliveryStatusService,
    {
      provide: APP_FILTER,
      useClass: RedactedExceptionFilter,
    },
  ],
})
export class MessageWorkerModule {}
