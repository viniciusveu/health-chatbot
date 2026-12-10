import { PrismaService } from '@app/database/prisma.service';
import type {
  OutboxRepositoryInterface,
  PendingOutboxMessage,
  RelayBatchResult,
} from './outbox.repository.interface';

/**
 * Upper bound for one batch. Publishes are fast (the broker confirms in
 * milliseconds) and the first failure ends the batch, so a batch normally
 * takes far less; Prisma's default of 5 s would leave no room for a single
 * publish that times out.
 */
const BATCH_TRANSACTION_TIMEOUT_MS = 30_000;

export class OutboxRepositoryPrisma implements OutboxRepositoryInterface {
  constructor(private readonly prisma: PrismaService) {}

  relayBatch(
    limit: number,
    publish: (message: PendingOutboxMessage) => Promise<void>,
    retryDelayMs: (attempts: number) => number,
    describeFailure: (error: unknown) => string,
  ): Promise<RelayBatchResult> {
    return this.prisma.$transaction(
      async (tx) => {
        const due = await tx.$queryRaw<PendingOutboxMessage[]>`
          SELECT id, queue, pattern, payload, attempts
          FROM "OutboxMessage"
          WHERE published_at IS NULL AND available_at <= now()
          ORDER BY id
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED`;

        let published = 0;
        for (const message of due) {
          try {
            await publish(message);
          } catch (error) {
            const attempts = message.attempts + 1;
            const retryAt = new Date(Date.now() + retryDelayMs(attempts));
            await tx.outboxMessage.update({
              where: { id: message.id },
              data: {
                attempts,
                availableAt: retryAt,
                lastError: describeFailure(error),
              },
            });
            return { published, failed: { message, error, retryAt } };
          }

          await tx.outboxMessage.update({
            where: { id: message.id },
            data: { publishedAt: new Date() },
          });
          published++;
        }
        return { published };
      },
      { timeout: BATCH_TRANSACTION_TIMEOUT_MS },
    );
  }

  async deletePublishedBefore(date: Date): Promise<number> {
    const { count } = await this.prisma.outboxMessage.deleteMany({
      where: { publishedAt: { lt: date } },
    });
    return count;
  }
}
