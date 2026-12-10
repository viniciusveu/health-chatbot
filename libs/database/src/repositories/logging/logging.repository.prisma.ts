import { LogDto } from '@app/shared/dtos';
import type {
  ClaimResult,
  LoggingRepositoryInterface,
  StatusCondition,
} from './logging.repository.interface';
import { Prisma } from '../../generated/prisma/client';
import type { OutboxFor } from '../outbox/outbox.repository.interface';
import { saveOutbox } from '../outbox/outbox.repository.prisma';
import { PrismaService } from '@app/database/prisma.service';

export class LoggingRepositoryPrisma implements LoggingRepositoryInterface {
  constructor(private readonly prisma: PrismaService) {}

  async create(data: any, outbox?: OutboxFor): Promise<number> {
    if (!outbox) {
      const logCreated = await this.prisma.messageLog.create({ data });
      return logCreated.id;
    }

    // The log row and its messages are saved together or not at all.
    return this.prisma.$transaction(async (tx) => {
      const logCreated = await tx.messageLog.create({ data });
      await saveOutbox(tx, outbox(logCreated.id));
      return logCreated.id;
    });
  }

  async update(id: number, data: any, outbox?: OutboxFor): Promise<void> {
    if (!outbox) {
      await this.prisma.messageLog.update({ data, where: { id } });
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.messageLog.update({ data, where: { id } });
      await saveOutbox(tx, outbox(id));
    });
  }

  async claim(
    id: number,
    from: StatusCondition,
    to: string,
    leaseMs: number,
  ): Promise<ClaimResult> {
    if (!Number.isInteger(id)) {
      throw new Error(`claim needs an integer id, got ${typeof id}`);
    }
    const statusMatches =
      'in' in from
        ? Prisma.sql`status = ANY(${from.in}::text[])`
        : Prisma.sql`status <> ALL(${from.notIn}::text[])`;
    // A claim from before leases existed has none: it counts as run out.
    const claimed = await this.prisma.$executeRaw`
      UPDATE "MessageLog"
      SET status = ${to},
          claimed_until = now() + make_interval(secs => ${leaseMs / 1000})
      WHERE id = ${id}
        AND (${statusMatches}
          OR (status = ${to}
            AND COALESCE(claimed_until, '-infinity') < now()))`;
    if (claimed === 1) {
      return 'claimed';
    }

    // Only a copy gets here, so the extra read is rare. If the row changed
    // since the update, either answer is safe: a finished row is `done`, and
    // a `held` copy is dead-lettered and can be replayed.
    const row = await this.prisma.messageLog.findUnique({
      where: { id },
      select: { status: true },
    });
    return row?.status === to ? 'held' : 'done';
  }

  async findByContactInfo(contactInfo: string): Promise<LogDto[]> {
    const logs = await this.prisma.messageLog.findMany({
      where: { contactInfo, msgError: null },
      // Callers take the last row as the latest one, so the order matters.
      orderBy: { id: 'asc' },
    });
    return logs as LogDto[];
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<LogDto | null> {
    const log = await this.prisma.messageLog.findUnique({
      where: { idempotencyKey },
    });
    return log as LogDto | null;
  }
}
