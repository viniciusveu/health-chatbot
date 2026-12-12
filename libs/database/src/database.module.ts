import { Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { KnexService } from './knex.service';
import { AppointmentRepositoryPrisma } from './repositories/appointment/appointment.repository.prisma';
import { AppointmentRepositoryKnex } from './repositories/appointment/appointment.repository.knex';
import { RepositoryFactory } from './repository.factory';
import { LoggingRepositoryPrisma } from './repositories/logging/logging.repository.prisma';
import { LoggingRepositoryKnex } from './repositories/logging/logging.repository.knex';
import { FeedbackRepositoryPrisma } from './repositories/feedback/feedback.repository.prisma';
import { FeedbackRepositoryKnex } from './repositories/feedback/feedback.repository.knex';
import { OutboxRepositoryPrisma } from './repositories/outbox/outbox.repository.prisma';
import { OutboxRepositoryKnex } from './repositories/outbox/outbox.repository.knex';
import { MessageDeliveryRepositoryPrisma } from './repositories/delivery/message-delivery.repository.prisma';
import { MessageDeliveryRepositoryKnex } from './repositories/delivery/message-delivery.repository.knex';
import { OutgoingMessageRepositoryPrisma } from './repositories/outgoing/outgoing-message.repository.prisma';
import { OutgoingMessageRepositoryKnex } from './repositories/outgoing/outgoing-message.repository.knex';

@Module({
  providers: [
    PrismaService,
    KnexService,
    {
      provide: 'AppointmentRepository',
      useFactory: (prisma: PrismaService, knex: KnexService) => {
        if (process.env.DB_TYPE === 'prisma') {
          return new AppointmentRepositoryPrisma(prisma);
        } else {
          return new AppointmentRepositoryKnex(knex);
        }
      },
      inject: [PrismaService, KnexService],
    },
    {
      provide: 'LoggingRepository',
      useFactory: (prisma: PrismaService, knex: KnexService) => {
        if (process.env.DB_TYPE === 'prisma') {
          return new LoggingRepositoryPrisma(prisma);
        } else {
          return new LoggingRepositoryKnex(knex);
        }
      },
      inject: [PrismaService, KnexService],
    },
    {
      provide: 'FeedbackRepository',
      useFactory: (prisma: PrismaService, knex: KnexService) => {
        if (process.env.DB_TYPE === 'prisma') {
          return new FeedbackRepositoryPrisma(prisma);
        } else {
          return new FeedbackRepositoryKnex(knex);
        }
      },
      inject: [PrismaService, KnexService],
    },
    {
      provide: 'OutboxRepository',
      useFactory: (prisma: PrismaService) =>
        process.env.DB_TYPE === 'prisma'
          ? new OutboxRepositoryPrisma(prisma)
          : new OutboxRepositoryKnex(),
      inject: [PrismaService],
    },
    {
      provide: 'MessageDeliveryRepository',
      useFactory: (prisma: PrismaService) =>
        process.env.DB_TYPE === 'prisma'
          ? new MessageDeliveryRepositoryPrisma(prisma)
          : new MessageDeliveryRepositoryKnex(),
      inject: [PrismaService],
    },
    {
      provide: 'OutgoingMessageRepository',
      useFactory: (prisma: PrismaService) =>
        process.env.DB_TYPE === 'prisma'
          ? new OutgoingMessageRepositoryPrisma(prisma)
          : new OutgoingMessageRepositoryKnex(),
      inject: [PrismaService],
    },
    RepositoryFactory,
  ],
  exports: [
    'AppointmentRepository',
    'LoggingRepository',
    'FeedbackRepository',
    'OutboxRepository',
    'MessageDeliveryRepository',
    'OutgoingMessageRepository',
    RepositoryFactory,
  ],
})
export class DatabaseModule {}
