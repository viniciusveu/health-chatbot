import { LogDto } from '@app/shared/dtos';
import type { LoggingRepositoryInterface } from './logging.repository.interface';
import { PrismaService } from '@app/database/prisma.service';

export class LoggingRepositoryPrisma implements LoggingRepositoryInterface {
  constructor(private readonly prisma: PrismaService) {}

  async create(data: any): Promise<number> {
    const logCreated = await this.prisma.messageLog.create({ data });
    return logCreated.id;
  }

  async update(id: number, data: any): Promise<void> {
    await this.prisma.messageLog.update({ data, where: { id } });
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
