import { LogDto } from '@app/shared/dtos';
import { randomUUID } from 'node:crypto';
import type {
  Claim,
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

  async update(
    id: number,
    data: any,
    outbox?: OutboxFor,
    claimToken?: string,
  ): Promise<void> {
    const where = claimToken ? { id, claimToken } : { id };
    try {
      if (!outbox) {
        await this.prisma.messageLog.update({ data, where });
        return;
      }

      await this.prisma.$transaction(async (tx) => {
        await tx.messageLog.update({ data, where });
        await saveOutbox(tx, outbox(id));
      });
    } catch (error) {
      // P2025: no row matched, here because the claim is no longer ours.
      if (claimToken && (error as { code?: string })?.code === 'P2025') {
        throw new Error(
          `Row ${id}: the claim was taken over, the outcome was not saved`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  async claim(
    id: number,
    from: StatusCondition,
    to: string,
    leaseMs: number,
  ): Promise<Claim> {
    if (!Number.isInteger(id)) {
      throw new Error(`claim needs an integer id, got ${typeof id}`);
    }
    const token = randomUUID();
    const statusMatches =
      'in' in from
        ? Prisma.sql`status = ANY(${from.in}::text[])`
        : Prisma.sql`status <> ALL(${from.notIn}::text[])`;
    // A claim from before leases existed has none: it counts as run out.
    const claimed = await this.prisma.$executeRaw`
      UPDATE "MessageLog"
      SET status = ${to},
          claimed_until = now() + make_interval(secs => ${leaseMs / 1000}),
          claim_token = ${token}::uuid
      WHERE id = ${id}
        AND (${statusMatches}
          OR (status = ${to}
            AND COALESCE(claimed_until, '-infinity') < now()))`;
    if (claimed === 1) {
      return { outcome: 'claimed', token };
    }

    // Only a copy gets here, so the extra read is rare. If the row changed
    // since the update, any answer is safe: a finished row is `done`, and a
    // `held` copy comes back after the lease.
    const row = await this.prisma.messageLog.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!row) {
      return { outcome: 'missing' };
    }
    return { outcome: row.status === to ? 'held' : 'done' };
  }

  async renewClaim(
    id: number,
    token: string,
    leaseMs: number,
  ): Promise<boolean> {
    const renewed = await this.prisma.$executeRaw`
      UPDATE "MessageLog"
      SET claimed_until = now() + make_interval(secs => ${leaseMs / 1000})
      WHERE id = ${id} AND claim_token = ${token}::uuid`;
    return renewed === 1;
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

  async findById(id: number): Promise<LogDto | null> {
    const log = await this.prisma.messageLog.findUnique({ where: { id } });
    return log as LogDto | null;
  }
}
