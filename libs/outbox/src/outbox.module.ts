import { Module } from '@nestjs/common';
import { ClientProxyFactory, Transport } from '@nestjs/microservices';
import { DatabaseModule } from '@app/database';
import { queueOptionsFor } from '@app/shared/helpers';
import {
  OUTBOX_CLIENT_FACTORY,
  OutboxClientFactory,
  OutboxRelay,
} from './outbox-relay';

const rabbitMqClientFor: OutboxClientFactory = (queue) =>
  ClientProxyFactory.create({
    transport: Transport.RMQ,
    options: queueOptionsFor(queue),
  });

/**
 * Runs the outbox relay in the app that imports it. Every relay can publish
 * every row, and a relay leases the rows it claims (see claimDue), so
 * several apps or replicas can run one at the same time.
 */
@Module({
  imports: [DatabaseModule],
  providers: [
    OutboxRelay,
    { provide: OUTBOX_CLIENT_FACTORY, useValue: rabbitMqClientFor },
  ],
  exports: [OutboxRelay],
})
export class OutboxModule {}
