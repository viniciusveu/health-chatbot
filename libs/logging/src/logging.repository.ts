import type { LoggingRepositoryInterface, OutboxFor } from '@app/database';
import { Injectable } from '@nestjs/common';
import { RepositoryFactory } from '@app/database/repository.factory';
import { LogDto } from '@app/shared/dtos';

@Injectable()
export class LoggingRepository implements LoggingRepositoryInterface {
  constructor(private readonly repositoryFactory: RepositoryFactory) {}

  async update(id: number, data: Partial<LogDto>): Promise<void> {
    const repo = this.repositoryFactory.getLoggingRepository();
    await repo.update(id, data);
  }

  create(data: Partial<LogDto>, outbox?: OutboxFor): Promise<number> {
    const repo = this.repositoryFactory.getLoggingRepository();
    return outbox ? repo.create(data, outbox) : repo.create(data);
  }

  updateIfStatus(
    id: number,
    status: string,
    data: Partial<LogDto>,
  ): Promise<boolean> {
    const repo = this.repositoryFactory.getLoggingRepository();
    return repo.updateIfStatus(id, status, data);
  }

  findByContactInfo(contactInfo: string): Promise<LogDto[]> {
    const repo = this.repositoryFactory.getLoggingRepository();
    return repo.findByContactInfo(contactInfo);
  }

  findByIdempotencyKey(idempotencyKey: string): Promise<LogDto | null> {
    const repo = this.repositoryFactory.getLoggingRepository();
    return repo.findByIdempotencyKey(idempotencyKey);
  }
}
