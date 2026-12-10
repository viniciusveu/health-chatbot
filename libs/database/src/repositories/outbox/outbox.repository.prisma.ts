import { PrismaService } from '@app/database/prisma.service';
import type {
  OutboxRepositoryInterface,
  PendingOutboxMessage,
} from './outbox.repository.interface';

export class OutboxRepositoryPrisma implements OutboxRepositoryInterface {
  constructor(private readonly prisma: PrismaService) {}

  async claimDue(
    limit: number,
    leaseMs: number,
  ): Promise<PendingOutboxMessage[]> {
    const claimed = await this.prisma.$queryRaw<PendingOutboxMessage[]>`
      UPDATE "OutboxMessage"
      SET available_at = now() + make_interval(secs => ${leaseMs / 1000})
      WHERE id IN (
        SELECT id FROM "OutboxMessage"
        WHERE published_at IS NULL AND available_at <= now()
        ORDER BY id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, queue, pattern, payload, attempts`;
    // RETURNING does not keep the subquery's order.
    return claimed.sort((a, b) => a.id - b.id);
  }

  async markPublished(id: number): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "OutboxMessage" SET published_at = now() WHERE id = ${id}`;
  }

  async markFailed(
    id: number,
    retryInMs: number,
    lastError: string,
  ): Promise<Date> {
    const [row] = await this.prisma.$queryRaw<{ available_at: Date }[]>`
      UPDATE "OutboxMessage"
      SET attempts = attempts + 1,
          available_at = now() + make_interval(secs => ${retryInMs / 1000}),
          last_error = ${lastError}
      WHERE id = ${id}
      RETURNING available_at`;
    return row?.available_at;
  }

  async release(ids: number[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.prisma.$executeRaw`
      UPDATE "OutboxMessage" SET available_at = now()
      WHERE id = ANY(${ids}) AND published_at IS NULL`;
  }

  async deletePublishedOlderThan(ageMs: number): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM "OutboxMessage"
      WHERE published_at < now() - make_interval(secs => ${ageMs / 1000})`;
  }
}
