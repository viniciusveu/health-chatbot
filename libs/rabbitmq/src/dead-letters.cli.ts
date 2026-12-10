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
    if (flag !== '--limit' || !Number.isInteger(limit) || limit < 1) {
      throw new Error(`--limit takes a positive whole number.\n${USAGE}`);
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
    ({ position, pattern, eventId, reason, deadLetteredAt }) =>
      [
        `#${position}`,
        pattern ?? '(no pattern)',
        `event ${eventId ?? '?'}`,
        reason ?? '?',
        deadLetteredAt?.toISOString() ?? '',
      ].join('  '),
  );
  return [`${deadLetterQueueOf(queue)}, oldest first:`, ...lines].join('\n');
}

async function main(): Promise<void> {
  const command = parseCommand(process.argv.slice(2));
  const connection = await connect(rabbitMqUrl());
  try {
    const channel = await connection.createConfirmChannel();
    // Fails, closing the channel, if the queue was never declared.
    await channel.checkQueue(deadLetterQueueOf(command.queue));
    const deadLetters = channel as unknown as DeadLetterChannel;

    if (command.action === 'list') {
      const letters = await listDeadLetters(
        deadLetters,
        command.queue,
        command.limit,
      );
      console.log(formatDeadLetters(command.queue, letters));
    } else {
      const moved = await replayDeadLetters(
        deadLetters,
        command.queue,
        command.limit,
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
