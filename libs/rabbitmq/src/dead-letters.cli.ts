/**
 * Looks at and replays the dead letters of a Nest queue.
 *
 *   npm run dlq -- list <queue> [--limit N]     (default 20)
 *   npm run dlq -- replay <queue> [--limit N]   (default 10)
 *
 * Connects to RABBITMQ_URL. Prints the pattern and eventId of each message,
 * never its payload: it holds the patient's number and messages.
 */
import 'dotenv/config';
import { connect } from 'amqplib';
import { QueuesEnum } from '@app/shared/enums';
import { deadLetterQueueOf, rabbitMqUrl } from '@app/shared/helpers';
import {
  type DeadLetter,
  type DeadLetterChannel,
  listDeadLetters,
  replayDeadLetters,
} from './dead-letters';

/** The queues the Nest services consume; assistant_queue's are handed off by the Python worker */
export const REPLAYABLE_QUEUES: string[] = [
  QueuesEnum.CHATBOT,
  QueuesEnum.MESSAGE_WORKER,
  QueuesEnum.INTEGRATIONS,
];

export interface Command {
  action: 'list' | 'replay';
  queue: string;
  limit: number;
}

const USAGE = `Usage: npm run dlq -- <list|replay> <queue> [--limit N]
Queues: ${REPLAYABLE_QUEUES.join(', ')}`;

export function parseCommand(args: string[]): Command {
  const [action, queue, ...options] = args;
  if (action !== 'list' && action !== 'replay') {
    throw new Error(USAGE);
  }
  if (!REPLAYABLE_QUEUES.includes(queue)) {
    throw new Error(`Unknown queue "${queue ?? ''}".\n${USAGE}`);
  }

  let limit = action === 'list' ? 20 : 10;
  if (options.length > 0) {
    const [flag, value] = options;
    limit = Number(value);
    // Anything else is refused: an option ignored by `replay` would still
    // move messages.
    if (
      options.length !== 2 ||
      flag !== '--limit' ||
      !Number.isInteger(limit) ||
      limit < 1
    ) {
      throw new Error(`The only option is --limit N (N > 0).\n${USAGE}`);
    }
  }
  return { action, queue, limit };
}

export function formatDeadLetters(
  queue: string,
  letters: DeadLetter[],
): string {
  if (letters.length === 0) {
    return `${deadLetterQueueOf(queue)} is empty.`;
  }
  const lines = letters.map(
    ({ position, pattern, eventId, appointmentId, reason, deadLetteredAt }) =>
      [
        `#${position}`,
        pattern ?? '(no pattern)',
        eventId === undefined && appointmentId !== undefined
          ? `appointment ${appointmentId}`
          : `event ${eventId ?? '?'}`,
        reason ?? '?',
        deadLetteredAt?.toISOString() ?? '',
      ]
        .join('  ')
        .trimEnd(),
  );
  return [`${deadLetterQueueOf(queue)}, oldest first:`, ...lines].join('\n');
}

async function main(): Promise<void> {
  const command = parseCommand(process.argv.slice(2));
  const connection = await connect(rabbitMqUrl());
  // When the broker closes the channel (a missing queue, say), amqplib also
  // emits 'error', which would crash the process with a stack trace. The
  // call that failed rejects with the same error, reported by main.
  connection.on('error', () => undefined);
  try {
    const channel = await connection.createConfirmChannel();
    channel.on('error', () => undefined);
    // Each fails, closing the channel, if the queue does not exist.
    const { messageCount } = await channel.checkQueue(
      deadLetterQueueOf(command.queue),
    );
    const deadLetters = channel as unknown as DeadLetterChannel;

    if (command.action === 'list') {
      const letters = await listDeadLetters(
        deadLetters,
        command.queue,
        command.limit,
      );
      console.log(formatDeadLetters(command.queue, letters));
    } else {
      // A publish to a missing queue would be confirmed and dropped.
      await channel.checkQueue(command.queue);
      const moved = await replayDeadLetters(
        deadLetters,
        command.queue,
        Math.min(command.limit, messageCount),
      );
      console.log(
        `Moved ${moved} message(s) from ${deadLetterQueueOf(command.queue)} back to ${command.queue}.`,
      );
    }
    await channel.close();
  } finally {
    await connection.close();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
