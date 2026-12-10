import { LogDto } from '@app/shared/dtos';
import type {
  LoggingRepositoryInterface,
  StatusCondition,
} from './logging.repository.interface';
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

  async updateIfStatus(id: number, status: StatusCondition, data: any) {
    // updateMany ignores an undefined filter, which would update every row
    // in that status.
    if (!Number.isInteger(id)) {
      throw new Error(`updateIfStatus needs an integer id, got ${typeof id}`);
    }
    const { count } = await this.prisma.messageLog.updateMany({
      where: { id, status },
      data,
    });
    return count === 1;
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
