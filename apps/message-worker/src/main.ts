// First: starts tracing before the modules it traces load.
import './instrumentation';
import { NestFactory } from '@nestjs/core';
import { MessageWorkerModule } from './message-worker.module';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { QueuesEnum } from '@app/shared/enums';
import { consumerOptions } from '@app/rabbitmq';
import { LoggingInterceptor } from '@app/logging/logging.interceptor';

async function bootstrap() {
  const app = await NestFactory.create(MessageWorkerModule);
  app.useGlobalInterceptors(new LoggingInterceptor());
  // On SIGTERM, lets the outbox relay finish its message in flight.
  app.enableShutdownHooks();

  app.connectMicroservice<MicroserviceOptions>(
    {
      transport: Transport.RMQ,
      // Manual acks: see MessageWorkerController.sendMessage.
      options: consumerOptions(QueuesEnum.MESSAGE_WORKER),
    },
    // The RabbitMQ handler gets the same global filter and interceptor as the
    // webhook; a hybrid app does not share them by default.
    { inheritAppConfig: true },
  );

  await app.startAllMicroservices();

  // 4000, so it does not clash with event-worker (3000) on the same host.
  const port = process.env.MESSAGE_WORKER_PORT || 4000;
  await app.listen(port);

  console.log(`MessageWorker HTTP server running on port ${port}`);
}
bootstrap().catch((error) => console.log(error));
