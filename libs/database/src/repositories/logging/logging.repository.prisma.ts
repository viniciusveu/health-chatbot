import { LogDto } from '@app/shared/dtos';
import type {
  LoggingRepositoryInterface,
  OutboxFor,
} from './logging.repository.interface';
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
      const messages = outbox(logCreated.id);
      if (messages.length > 0) {
        await tx.outboxMessage.createMany({
          data: messages.map(({ queue, pattern, payload }) => ({
            queue,
            pattern,
            payload: payload as object,
          })),
        });
      }
      return logCreated.id;
    });
  }

  async update(id: number, data: any): Promise<void> {
    await this.prisma.messageLog.update({ data, where: { id } });
  }

  async updateIfStatus(id: number, status: string, data: any) {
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
