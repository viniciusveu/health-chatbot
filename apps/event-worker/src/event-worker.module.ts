import { Module } from '@nestjs/common';
import { EventWorkerController } from './event-worker.controller';
import { EventWorkerService } from './event-worker.service';
import { ConfigModule } from '@nestjs/config';
import { OutboxModule } from '@app/outbox';
import { ConsumerQueuesModule } from '@app/rabbitmq';
import { QueuesEnum } from '@app/shared/enums';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { LoggingInterceptor } from '@app/logging/logging.interceptor';
import { RedactedExceptionFilter } from '@app/logging/redacted-exception.filter';
import { AuthModule } from '@app/auth';
import { LoggingModule } from '@app/logging';
import { HubSpotModule } from '@app/hubspot';
import { HubSpotWebhookController } from './integrations/hubspot/hubspot-webhook.controller';
import { HubSpotWebhookService } from './integrations/hubspot/hubspot-webhook.service';
import { HubSpotFeedbackController } from './integrations/hubspot/hubspot-feedback.controller';
import { HubSpotFeedbackSyncService } from './integrations/hubspot/hubspot-feedback-sync.service';
import { TelemetryModule } from '@app/telemetry';
import { DatabaseModule } from '@app/database';

@Module({
  imports: [
    // Sends the last spans before the process exits.
    TelemetryModule,
    AuthModule,
    LoggingModule,
    // The appointment's patient, saved with each event (EventWorkerService)
    DatabaseModule,
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', 'apps/event-worker/.env'],
    }),
    OutboxModule,
    // Keeps the ratings that waited past the queue's TTL.
    ConsumerQueuesModule.forQueue(QueuesEnum.INTEGRATIONS),
    HubSpotModule,
  ],
  controllers: [
    EventWorkerController,
    HubSpotWebhookController,
    HubSpotFeedbackController,
  ],
  providers: [
    EventWorkerService,
    HubSpotWebhookService,
    HubSpotFeedbackSyncService,
    {
      provide: APP_INTERCEPTOR,
      useClass: LoggingInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: RedactedExceptionFilter,
    },
  ],
})
export class EventWorkerModule {}
