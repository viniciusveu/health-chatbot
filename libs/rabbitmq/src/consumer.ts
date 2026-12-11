import type { RmqContext } from '@nestjs/microservices';
import { deadLetterQueueOf, queueOptionsFor } from '@app/shared/helpers';

/**
 * How long a copy whose claim another consumer holds waits before it comes
 * back. At least CLAIM_LEASE_MS (@app/logging), so the lease of a consumer
 * that died has run out by then and the copy takes the message over.
 */
export const CLAIM_RETRY_DELAY_MS = 60 * 1000;
/**
 * Rounds a held copy makes before it is dead-lettered: about 15 minutes,
 * longer than any handler runs (an LLM call with its retries takes up to
 * about 10). A live consumer renews its claim, so until it finishes, its
 * copies keep coming back as held.
 */
export const CLAIM_RETRY_MAX = 15;

/** What a delivery carries, as amqplib gives it */
interface Delivery {
  content: Buffer;
  properties: { headers?: Record<string, any> } & Record<string, any>;
}

/**
 * Counts the rounds a copy made through the retry queue. A header of our
 * own: RabbitMQ 4 no longer updates an x-death header that a client
 * republished.
 */
export const CLAIM_RETRIES_HEADER = 'claim-retries';

/**
 * `headers` without the dead-letter history the broker adds (x-death,
 * x-first-death-*, x-last-death-*). A client must not republish it:
 * RabbitMQ 4 no longer updates it, so it would go stale. The broker writes
 * a new one if the message is dead-lettered again.
 */
export function withoutDeathHeaders(
  headers: Record<string, any> = {},
): Record<string, any> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) =>
        name !== 'x-death' &&
        !name.startsWith('x-first-death-') &&
        !name.startsWith('x-last-death-'),
    ),
  );
}

/** The part of amqplib's ConfirmChannel that settles and republishes */
interface DeliveryChannel {
  ack(message: unknown): void;
  nack(message: unknown, allUpTo?: boolean, requeue?: boolean): void;
  assertQueue(queue: string, options: Record<string, any>): Promise<unknown>;
  sendToQueue(
    queue: string,
    content: Buffer,
    options: Record<string, any>,
    confirmed: (error: unknown) => void,
  ): boolean;
}

/**
 * Options for a service that consumes `queue` with manual acks. Each handler
 * settles its message (ack, deadLetter, retryLater), so a message leaves the
 * queue only once it was handled: if the service dies first, RabbitMQ
 * delivers it again. With auto-ack (Nest's default) it was gone the moment
 * it arrived.
 */
export function consumerOptions(queue: string): Record<string, any> {
  return {
    ...queueOptionsFor(queue),
    noAck: false,
    // A handler that throws gets its message dead-lettered, as deadLetter
    // does, instead of leaving it unacked.
    nackOnInternalError: true,
    // No limit, as under auto-ack. A message that waits in the queue counts
    // against its TTL (120 s) and one the consumer holds does not, so with a
    // limit a backlog behind slow LLM calls would expire. Bounding it needs
    // a longer TTL first, and RabbitMQ cannot change a queue's arguments in
    // place.
    prefetchCount: 0,
  };
}

/** Removes the message from the queue: it was handled, or needs nothing. */
export function ack(context: RmqContext): void {
  channelOf(context).ack(context.getMessage());
}

/**
 * Moves the message to `<queue>.dlq`, where it waits to be looked at and
 * replayed. It is not requeued: a message that cannot be handled now would
 * come straight back.
 *
 * The queue is declared first. ConsumerQueues declares it too, but only
 * once the app has started, and RabbitMQ drops a dead letter that has no
 * queue to go to.
 */
export async function deadLetter(
  context: RmqContext,
  queue: string,
): Promise<void> {
  const channel = channelOf(context);
  await channel.assertQueue(deadLetterQueueOf(queue), deadLetterQueueOptions());
  channel.nack(context.getMessage(), false, false);
}

export function deadLetterQueueOptions(): Record<string, any> {
  return { durable: true };
}

/** Where a message waits before it goes back to `queue` (see retryLater) */
export function retryQueueOf(queue: string): string {
  return `${queue}.retry`;
}

/** Its expired messages go back to `queue`, through the default exchange. */
export function retryQueueOptions(queue: string): Record<string, any> {
  return {
    durable: true,
    arguments: {
      'x-dead-letter-exchange': '',
      'x-dead-letter-routing-key': queue,
    },
  };
}

/**
 * Hands the message back to `queue` after CLAIM_RETRY_DELAY_MS: publishes it
 * to `<queue>.retry`, whose expired messages the broker dead-letters into
 * `queue`, then acks this delivery once the broker confirmed the publish.
 * After CLAIM_RETRY_MAX rounds (CLAIM_RETRIES_HEADER) it dead-letters the
 * message instead. Says whether the message will come back.
 *
 * Requeueing would not do: RabbitMQ delivers a requeued message again at
 * once, long before the lease runs out.
 */
export async function retryLater(
  context: RmqContext,
  queue: string,
): Promise<boolean> {
  const message = context.getMessage() as Delivery;
  const headers = withoutDeathHeaders(message.properties.headers);
  const retries = Number(headers[CLAIM_RETRIES_HEADER] ?? 0);
  if (retries >= CLAIM_RETRY_MAX) {
    await deadLetter(context, queue);
    return false;
  }

  const channel = channelOf(context);
  // A publish to a queue that does not exist is confirmed all the same, and
  // the message dropped: declared first, as in deadLetter.
  await channel.assertQueue(retryQueueOf(queue), retryQueueOptions(queue));
  // Nest consumes on a confirm channel (amqp-connection-manager's default),
  // so the callback runs once the broker has the copy. If it refuses it,
  // this throws and Nest dead-letters the delivery: nothing is lost.
  await new Promise<void>((resolve, reject) =>
    channel.sendToQueue(
      retryQueueOf(queue),
      message.content,
      {
        ...message.properties,
        headers: { ...headers, [CLAIM_RETRIES_HEADER]: retries + 1 },
        // Per message, not on the queue: the delay can change without
        // recreating the queue. The broker drops it when it dead-letters
        // the message back.
        expiration: String(CLAIM_RETRY_DELAY_MS),
        persistent: true,
      },
      (error) => (error ? reject(error) : resolve()),
    ),
  );
  channel.ack(message);
  return true;
}

function channelOf(context: RmqContext): DeliveryChannel {
  // The channel the message came on: after a reconnect, settling it on
  // another channel would close that one.
  return context.getChannelRef() as DeliveryChannel;
}
