import type { RmqContext } from '@nestjs/microservices';
import { queueOptionsFor } from '@app/shared/helpers';

/** Unacked messages a consumer holds at a time */
export const CONSUMER_PREFETCH = 10;

/** The part of amqplib's Channel that settles a delivery */
interface DeliveryChannel {
  ack(message: unknown): void;
  nack(message: unknown, allUpTo?: boolean, requeue?: boolean): void;
}

/**
 * Options for a service that consumes `queue` with manual acks. Each handler
 * settles its message with `ack` or `deadLetter`, so a message leaves the
 * queue only once it was handled: if the service dies first, RabbitMQ
 * delivers it again. With auto-ack (Nest's default) it was gone the moment
 * it arrived.
 */
export function consumerOptions(queue: string): Record<string, any> {
  return {
    ...queueOptionsFor(queue),
    noAck: false,
    // A handler that throws gets its message dead-lettered, as deadLetter
    // does, instead of leaving it unacked and holding a prefetch slot.
    nackOnInternalError: true,
    prefetchCount: CONSUMER_PREFETCH,
  };
}

/** Removes the message from the queue: it was handled, or needs nothing. */
export function ack(context: RmqContext): void {
  channelOf(context).ack(context.getMessage());
}

/**
 * Moves the message to the queue's dead-letter queue (`<queue>.dlq`), where
 * it waits to be looked at and replayed. It is not requeued: a message that
 * cannot be handled now would come straight back.
 */
export function deadLetter(context: RmqContext): void {
  channelOf(context).nack(context.getMessage(), false, false);
}

function channelOf(context: RmqContext): DeliveryChannel {
  // The channel the message came on: after a reconnect, settling it on
  // another channel would close that one.
  return context.getChannelRef() as DeliveryChannel;
}
