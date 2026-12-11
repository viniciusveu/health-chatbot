import { randomUUID } from 'node:crypto';
import { traceHeadersOf } from '@app/telemetry/propagation';
import { PrismaService } from '@app/database/prisma.service';
import type {
  ClaimedMessage,
  OutboxMessageInput,
  OutboxRepositoryInterface,
  PendingOutboxMessage,
} from './outbox.repository.interface';
import type { Prisma } from '../../generated/prisma/client';

/**
 * Writes outbox messages inside the caller's transaction, so they commit or
 * roll back with the row that produced them. Each keeps the current trace
 * (the request or the message being handled), for the relay to pass on.
 */
export async function saveOutbox(
  tx: Prisma.TransactionClient,
  messages: OutboxMessageInput[],
): Promise<void> {
  if (messages.length === 0) {
    return;
  }
  const traceContext = traceHeadersOf();
  await tx.outboxMessage.createMany({
    data: messages.map(({ queue, pattern, payload }) => ({
      queue,
      pattern,
      payload: payload as object,
      ...(traceContext && { traceContext }),
    })),
  });
}

export class OutboxRepositoryPrisma implements OutboxRepositoryInterface {
  constructor(private readonly prisma: PrismaService) {}

  async claimDue(
    limit: number,
    leaseMs: number,
  ): Promise<PendingOutboxMessage[]> {
    const leaseToken = randomUUID();
    const claimed = await this.prisma.$queryRaw<
      Omit<PendingOutboxMessage, 'leaseToken'>[]
    >`
      UPDATE "OutboxMessage"
      SET available_at = now() + make_interval(secs => ${leaseMs / 1000}),
          lease_token = ${leaseToken}::uuid
      WHERE id IN (
        SELECT id FROM "OutboxMessage"
        WHERE published_at IS NULL AND available_at <= now()
        ORDER BY id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, queue, pattern, payload, attempts,
        trace_context AS "traceContext"`;
    return (
      claimed
        .map((message) => ({ ...message, leaseToken }))
        // RETURNING does not keep the subquery's order.
        .sort((a, b) => a.id - b.id)
    );
  }

  async markPublished(id: number): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "OutboxMessage" SET published_at = now() WHERE id = ${id}`;
  }

  async markFailed(
    { id, leaseToken }: ClaimedMessage,
    retryInMs: number,
    lastError: string,
  ): Promise<Date | undefined> {
    const [row] = await this.prisma.$queryRaw<{ available_at: Date }[]>`
      UPDATE "OutboxMessage"
      SET attempts = attempts + 1,
          available_at = now() + make_interval(secs => ${retryInMs / 1000}),
          last_error = ${lastError}
      WHERE id = ${id} AND lease_token = ${leaseToken}::uuid
      RETURNING available_at`;
    return row?.available_at;
  }

  async release(messages: ClaimedMessage[]): Promise<void> {
    if (messages.length === 0) {
      return;
    }
    // A batch shares one claim, but nothing here relies on it.
    for (const [leaseToken, ids] of groupIdsByToken(messages)) {
      await this.prisma.$executeRaw`
        UPDATE "OutboxMessage" SET available_at = now()
        WHERE id = ANY(${ids}) AND lease_token = ${leaseToken}::uuid
          AND published_at IS NULL`;
    }
  }

  async deletePublishedOlderThan(ageMs: number): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM "OutboxMessage"
      WHERE published_at < now() - make_interval(secs => ${ageMs / 1000})`;
  }
}

function groupIdsByToken(messages: ClaimedMessage[]): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  for (const { id, leaseToken } of messages) {
    groups.set(leaseToken, [...(groups.get(leaseToken) ?? []), id]);
  }
  return groups;
}
