import { NestFactory } from '@nestjs/core';
import { EventWorkerModule } from './event-worker.module';
import { ValidationPipe } from '@nestjs/common';

async function bootstrap() {
  // rawBody keeps the exact bytes HubSpot signed (see HubSpotSignatureGuard).
  const app = await NestFactory.create(EventWorkerModule, { rawBody: true });
  app.useGlobalPipes(new ValidationPipe());
  await app.listen(process.env.EVENT_WORKER_PORT ?? 3000);
}
bootstrap().catch((error) => console.log(error));
