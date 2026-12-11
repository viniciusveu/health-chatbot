import { deadLetterQueueOf } from '@app/shared/helpers';
import { CLAIM_RETRIES_HEADER, withoutDeathHeaders } from './consumer';

/** A dead letter, described without its payload (it holds patient data) */
export interface DeadLetter {
  /** Position in the dead-letter queue, from 1 */
  position: number;
  /** Nest event pattern, e.g. send-message */
  pattern?: string;
  /** The MessageLog row it is about */
  eventId?: unknown;
  /** For a rating for the CRM, which carries no eventId */
  appointmentId?: unknown;
  /** Why the broker dead-lettered it: `rejected` (it failed, or could not be handled) or `expired` */
  reason?: string;
  deadLetteredAt?: Date;
}

/** A message as amqplib's basic.get returns it */
interface GotMessage {
  content: Buffer;
  properties: { headers?: Record<string, any> } & Record<string, any>;
}

/** The part of amqplib's ConfirmChannel this needs */
export interface DeadLetterChannel {
  get(queue: string, options: { noAck: boolean }): Promise<GotMessage | false>;
  ack(message: GotMessage): void;
  nack(message: GotMessage, allUpTo?: boolean, requeue?: boolean): void;
  sendToQueue(
    queue: string,
    content: Buffer,
    options: Record<string, any>,
    confirmed: (error: unknown) => void,
  ): boolean;
}

/**
 * Describes up to `limit` dead letters of `queue` without removing them:
 * each one is fetched and then put back (requeued) where it was.
 */
export async function listDeadLetters(
  channel: DeadLetterChannel,
  queue: string,
  limit: number,
): Promise<DeadLetter[]> {
  const fetched: GotMessage[] = [];
  try {
    for (let i = 0; i < limit; i++) {
      const message = await channel.get(deadLetterQueueOf(queue), {
        noAck: false,
      });
      if (!message) break;
      fetched.push(message);
    }
    return fetched.map((message, index) => describe(message, queue, index + 1));
  } finally {
    for (const message of fetched) {
      putBack(channel, message);
    }
  }
}

/**
 * Moves up to `limit` dead letters of `queue` back to `queue`, oldest
 * first, and says how many it moved. Each one leaves the dead-letter queue
 * only once the broker has confirmed its copy, so a failure halfway loses
 * nothing (at worst a message is in both queues, and the consumer's claim
 * skips the second copy).
 *
 * The caller checks that `queue` exists (a publish to a missing queue is
 * confirmed and dropped) and caps `limit` at the dead letters there were
 * when it started: one that fails again at once goes back to the end of
 * the dead-letter queue, and must not be replayed twice in one run.
 *
 * A replayed message starts over: no claim retries counted, no expiry, no
 * dead-letter history. Consumers handle it as any copy: a message already
 * handled is acked and skipped, so replaying the whole queue is safe.
 */
export async function replayDeadLetters(
  channel: DeadLetterChannel,
  queue: string,
  limit: number,
): Promise<number> {
  let moved = 0;
  while (moved < limit) {
    const message = await channel.get(deadLetterQueueOf(queue), {
      noAck: false,
    });
    if (!message) break;

    const headers = withoutDeathHeaders(message.properties.headers);
    delete headers[CLAIM_RETRIES_HEADER];
    const properties: Record<string, any> = {
      ...message.properties,
      headers,
      persistent: true,
    };
    delete properties.expiration;
    try {
      await new Promise<void>((resolve, reject) =>
        channel.sendToQueue(queue, message.content, properties, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
    } catch (error) {
      putBack(channel, message);
      throw error;
    }
    channel.ack(message);
    moved++;
  }
  return moved;
}

/**
 * Returns a fetched message to the dead-letter queue. If the channel has
 * closed, the broker returns it anyway, and the error that closed it is
 * the one worth reporting.
 */
function putBack(channel: DeadLetterChannel, message: GotMessage): void {
  try {
    channel.nack(message, false, true);
  } catch {
    // Channel closed: see above.
  }
}

function describe(
  message: GotMessage,
  queue: string,
  position: number,
): DeadLetter {
  // Newest first; the entry for `queue` says why it left that queue (a
  // retry round adds one for `<queue>.retry`).
  const deaths: { queue?: string; reason?: string; time?: unknown }[] =
    message.properties.headers?.['x-death'] ?? [];
  const death = deaths.find((entry) => entry.queue === queue) ?? deaths[0];
  let pattern: string | undefined;
  let eventId: unknown;
  let appointmentId: unknown;
  try {
    const packet = JSON.parse(message.content.toString());
    pattern = packet?.pattern;
    eventId = packet?.data?.eventId;
    appointmentId = packet?.data?.appointmentId;
  } catch {
    // Not a Nest packet: shown without pattern or eventId.
  }
  return {
    position,
    pattern,
    eventId,
    appointmentId,
    reason: death?.reason,
    deadLetteredAt: timeOf(death?.time),
  };
}

/** amqplib decodes a header timestamp as { '!': 'timestamp', value: seconds } */
function timeOf(time: unknown): Date | undefined {
  const seconds =
    typeof time === 'number'
      ? time
      : (time as { value?: number } | undefined)?.value;
  return typeof seconds === 'number' ? new Date(seconds * 1000) : undefined;
}
