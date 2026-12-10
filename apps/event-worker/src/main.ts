import { NestFactory } from '@nestjs/core';
import { EventWorkerModule } from './event-worker.module';
import { ValidationPipe } from '@nestjs/common';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { QueuesEnum } from '@app/shared/enums';
import {
  generateQueueOptions,
  INTEGRATIONS_QUEUE_TTL_MS,
} from '@app/shared/helpers';

async function bootstrap() {
  // rawBody keeps the exact bytes HubSpot signed (see HubSpotSignatureGuard).
  const app = await NestFactory.create(EventWorkerModule, { rawBody: true });
  app.useGlobalPipes(new ValidationPipe());

  // Hybrid app: HTTP for inbound webhooks, RabbitMQ for chatbot events that
  // must reach the CRM (outbound integrations).
  app.connectMicroservice<MicroserviceOptions>(
    {
      transport: Transport.RMQ,
      options: {
        ...generateQueueOptions(
          QueuesEnum.INTEGRATIONS,
          INTEGRATIONS_QUEUE_TTL_MS,
        ),
        // One event at a time, acknowledged by the handler when it is done
        // (HubSpotFeedbackController): a backlog reaches HubSpot at a pace its
        // rate limits accept, and two ratings for the same appointment are
        // written in the order they were given.
        noAck: false,
        prefetchCount: 1,
      },
    },
    // The RabbitMQ handlers get the same global filter, interceptor and pipe
    // as the HTTP routes; a hybrid app does not share them by default.
    { inheritAppConfig: true },
  );
  await app.startAllMicroservices();

  await app.listen(process.env.EVENT_WORKER_PORT ?? 3000);
}
bootstrap().catch((error) => console.log(error));
