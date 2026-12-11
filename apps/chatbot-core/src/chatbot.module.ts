import { Module } from '@nestjs/common';
import { ChatbotController } from './interfaces/controllers/chatbot.controller';
import { ConfigModule } from '@nestjs/config';
import { textGeneratorProvider } from './infrastructure/providers/text-generation/text-generator.provider';
import { DatabaseModule } from '@app/database';
import { AppointmentRepository } from './infrastructure/repositories/appointment.repository';
import { AppointmentCreatedUseCase } from './application/use-cases/appointment-created.use-case';
import { ConfirmAppointmentUseCase } from './application/use-cases/confirm-appointment.use-case';
import { MessageReceivedUseCase } from './application/use-cases/message-received.use-case';
import { OutboxModule } from '@app/outbox';
import { ConsumerQueuesModule } from '@app/rabbitmq';
import { QueuesEnum } from '@app/shared/enums';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { LoggingInterceptor } from '@app/logging/logging.interceptor';
import { RedactedExceptionFilter } from '@app/logging/redacted-exception.filter';
import { LoggingModule } from '@app/logging';
import { GetAppointmentFeedbackUseCase } from './application/use-cases/get-appointment-feedback.use-case';
import { FeedbackRepository } from './infrastructure/repositories/feedback.repository';
import { TelemetryModule } from '@app/telemetry';

const USE_CASES = [
  AppointmentCreatedUseCase,
  ConfirmAppointmentUseCase,
  MessageReceivedUseCase,
  GetAppointmentFeedbackUseCase,
  // Add more use cases here
];

@Module({
  imports: [
    // Sends the last spans before the process exits.
    TelemetryModule,
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', 'apps/chatbot-core/.env'],
    }),
    // Publishes what the use cases save in the outbox: WhatsApp messages,
    // assistant questions and ratings for the CRM.
    OutboxModule,
    // The dead-letter and retry queues of the queue it consumes.
    ConsumerQueuesModule.forQueue(QueuesEnum.CHATBOT),
    DatabaseModule,
    LoggingModule,
  ],
  controllers: [ChatbotController],
  providers: [
    textGeneratorProvider,
    AppointmentRepository,
    FeedbackRepository,
    {
      provide: APP_INTERCEPTOR,
      useClass: LoggingInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: RedactedExceptionFilter,
    },
    ...USE_CASES,
  ],
})
export class ChatbotModule {}
