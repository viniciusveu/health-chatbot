import { Injectable } from '@nestjs/common';
import { KnexService } from '@app/database/knex.service';
import type {
  LoggingRepositoryInterface,
  OutboxFor,
} from './logging.repository.interface';
import { OUTBOX_NEEDS_PRISMA } from '../outbox/outbox.repository.knex';
import { LogDto } from '@app/shared/dtos';

@Injectable()
export class LoggingRepositoryKnex implements LoggingRepositoryInterface {
  constructor(private readonly knexService: KnexService) {}

  async create(data: Partial<LogDto>, outbox?: OutboxFor): Promise<number> {
    if (outbox) {
      throw new Error(OUTBOX_NEEDS_PRISMA);
    }
    const logCreated = await this.knexService.db('msgLogging').insert(data);
    return logCreated.id;
  }

  async update(id: number, data: Partial<LogDto>): Promise<void> {
    await this.knexService.db('msgLogging').update(id, data);
  }

  async updateIfStatus(
    id: number,
    status: string,
    data: Partial<LogDto>,
  ): Promise<boolean> {
    const count = await this.knexService
      .db('msgLogging')
      .where({ id, status })
      .update(data);
    return count === 1;
  }

  async findByContactInfo(contactInfo: string): Promise<LogDto[]> {
    const logs = await this.knexService
      .db('msgLogging')
      .where({ contactInfo, msgError: null });
    return logs;
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<LogDto | null> {
    const log = await this.knexService
      .db('msgLogging')
      .where({ idempotencyKey })
      .first();
    return log ?? null;
  }
}
