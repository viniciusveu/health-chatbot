import { Module } from '@nestjs/common';
import { ChatbotController } from './interfaces/controllers/chatbot.controller';
import { ConfigModule } from '@nestjs/config';
import { textGeneratorProvider } from './infrastructure/providers/text-generation/text-generator.provider';
import { DatabaseModule } from '@app/database';
import { QueueClientsEnum, QueuesEnum } from '@app/shared/enums';
import { AppointmentRepository } from './infrastructure/repositories/appointment.repository';
import { AppointmentCreatedUseCase } from './application/use-cases/appointment-created.use-case';
import { ConfirmAppointmentUseCase } from './application/use-cases/confirm-appointment.use-case';
import { MessageReceivedUseCase } from './application/use-cases/message-received.use-case';
import { QueueModule } from '@app/queue';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { LoggingInterceptor } from '@app/logging/logging.interceptor';
import { RedactedExceptionFilter } from '@app/logging/redacted-exception.filter';
import { LoggingModule } from '@app/logging';
import { GetAppointmentFeedbackUseCase } from './application/use-cases/get-appointment-feedback.use-case';
import { FeedbackRepository } from './infrastructure/repositories/feedback.repository';
import { ClientsModule, Transport } from '@nestjs/microservices';
import {
  generateQueueOptions,
  INTEGRATIONS_QUEUE_TTL_MS,
} from '@app/shared/helpers';
import { AssistantGateway } from './infrastructure/providers/assistant.gateway';
import { IntegrationsGateway } from './infrastructure/providers/integrations.gateway';

const USE_CASES = [
  AppointmentCreatedUseCase,
  ConfirmAppointmentUseCase,
  MessageReceivedUseCase,
  GetAppointmentFeedbackUseCase,
  // Add more use cases here
];

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', 'apps/chatbot-core/.env'],
    }),
    QueueModule.register(QueuesEnum.MESSAGE_WORKER),
    ClientsModule.register([
      {
        name: QueueClientsEnum.ASSISTANT,
        transport: Transport.RMQ,
        options: generateQueueOptions(QueuesEnum.ASSISTANT),
      },
      {
        name: QueueClientsEnum.INTEGRATIONS,
        transport: Transport.RMQ,
        options: generateQueueOptions(
          QueuesEnum.INTEGRATIONS,
          INTEGRATIONS_QUEUE_TTL_MS,
        ),
      },
    ]),
    DatabaseModule,
    LoggingModule,
  ],
  controllers: [ChatbotController],
  providers: [
    textGeneratorProvider,
    AssistantGateway,
    IntegrationsGateway,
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
