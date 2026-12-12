import type {
  Claim,
  LoggingRepositoryInterface,
  OutboxFor,
  StatusCondition,
} from '@app/database';
import { Injectable } from '@nestjs/common';
import { RepositoryFactory } from '@app/database/repository.factory';
import { LogDto } from '@app/shared/dtos';

@Injectable()
export class LoggingRepository implements LoggingRepositoryInterface {
  constructor(private readonly repositoryFactory: RepositoryFactory) {}

  async update(
    id: number,
    data: Partial<LogDto>,
    outbox?: OutboxFor,
    claimToken?: string,
  ): Promise<void> {
    const repo = this.repositoryFactory.getLoggingRepository();
    if (claimToken) {
      await repo.update(id, data, outbox, claimToken);
    } else {
      await (outbox ? repo.update(id, data, outbox) : repo.update(id, data));
    }
  }

  create(data: Partial<LogDto>, outbox?: OutboxFor): Promise<number> {
    const repo = this.repositoryFactory.getLoggingRepository();
    return outbox ? repo.create(data, outbox) : repo.create(data);
  }

  claim(
    id: number,
    from: StatusCondition,
    to: string,
    leaseMs: number,
  ): Promise<Claim> {
    const repo = this.repositoryFactory.getLoggingRepository();
    return repo.claim(id, from, to, leaseMs);
  }

  renewClaim(id: number, token: string, leaseMs: number): Promise<boolean> {
    const repo = this.repositoryFactory.getLoggingRepository();
    return repo.renewClaim(id, token, leaseMs);
  }

  findByContactInfo(contactInfo: string): Promise<LogDto[]> {
    const repo = this.repositoryFactory.getLoggingRepository();
    return repo.findByContactInfo(contactInfo);
  }

  findByIdempotencyKey(idempotencyKey: string): Promise<LogDto | null> {
    const repo = this.repositoryFactory.getLoggingRepository();
    return repo.findByIdempotencyKey(idempotencyKey);
  }

  findById(id: number): Promise<LogDto | null> {
    const repo = this.repositoryFactory.getLoggingRepository();
    return repo.findById(id);
  }
}
