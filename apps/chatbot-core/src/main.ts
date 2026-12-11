// First: starts tracing before the modules it traces load.
import './instrumentation';
import { NestFactory } from '@nestjs/core';
import { ChatbotModule } from './chatbot.module';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { QueuesEnum } from '@app/shared/enums';
import { consumerOptions } from '@app/rabbitmq';

async function bootstrap() {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(
    ChatbotModule,
    {
      transport: Transport.RMQ,
      // Manual acks: see ChatbotController.handleOnce.
      options: consumerOptions(QueuesEnum.CHATBOT),
    },
  );
  // On SIGTERM, lets the outbox relay finish its message in flight.
  app.enableShutdownHooks();
  await app.listen();
}
bootstrap().catch((error) => console.log(error));
