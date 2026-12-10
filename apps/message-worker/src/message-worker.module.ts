import { Module } from '@nestjs/common';
import { MessageWorkerController } from './message-worker.controller';
import { MessageWorkerService } from './message-worker.service';
import { ConfigModule } from '@nestjs/config';
import { QueuesEnum } from '@app/shared/enums';
import { QueueModule } from '@app/queue';
import { LoggingModule } from '@app/logging';
import { TwilioService } from './twilio.service';
import { APP_FILTER } from '@nestjs/core';
import { RedactedExceptionFilter } from '@app/logging/redacted-exception.filter';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    QueueModule.register(QueuesEnum.CHATBOT),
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
