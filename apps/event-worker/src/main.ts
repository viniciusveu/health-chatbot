// First: starts tracing before the modules it traces load.
import './instrumentation';
import { NestFactory } from '@nestjs/core';
import { EventWorkerModule } from './event-worker.module';
import { ValidationPipe } from '@nestjs/common';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { LoggingInterceptor } from '@app/logging/logging.interceptor';
import { RedactedExceptionFilter } from '@app/logging/redacted-exception.filter';
import { QueuesEnum } from '@app/shared/enums';
import { queueOptionsFor } from '@app/shared/helpers';

async function bootstrap() {
  // rawBody keeps the exact bytes HubSpot signed (see HubSpotSignatureGuard).
  const app = await NestFactory.create(EventWorkerModule, { rawBody: true });
  app.useGlobalPipes(new ValidationPipe());
  // On SIGTERM (docker compose down, a deploy), lets the outbox relay finish
  // its current batch and closes the connections before the process exits.
  app.enableShutdownHooks();

  // Hybrid app: HTTP for inbound webhooks, RabbitMQ for chatbot events that
  // must reach the CRM (outbound integrations).
  const integrations = app.connectMicroservice<MicroserviceOptions>(
    {
      transport: Transport.RMQ,
      options: {
        ...queueOptionsFor(QueuesEnum.INTEGRATIONS),
        // One event at a time, acknowledged by the handler when it is done
        // (HubSpotFeedbackController): a backlog reaches HubSpot at a pace its
        // rate limits accept, and two ratings for the same appointment are
        // written in the order they were given.
        noAck: false,
        prefetchCount: 1,
      },
    },
    // Deferred, so that the enhancers below are in place when the handlers
    // are bound (on startAllMicroservices); otherwise Nest ignores them.
    { deferInitialization: true },
  );
  // A hybrid app does not share its global enhancers with the queue, and
  // here it should not share them all: the handler acks by hand, so a pipe
  // that rejected an event before the handler ran would leave it unacked and,
  // with prefetchCount 1, block the queue. So only the filter and the
  // interceptor, which never stop an event from reaching the handler.
  integrations.useGlobalFilters(new RedactedExceptionFilter());
  integrations.useGlobalInterceptors(new LoggingInterceptor());
  await app.startAllMicroservices();

  await app.listen(process.env.EVENT_WORKER_PORT ?? 3000);
}
bootstrap().catch((error) => console.log(error));
