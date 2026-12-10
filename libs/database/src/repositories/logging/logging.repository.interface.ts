import { LogDto } from '@app/shared/dtos';
import type { OutboxMessageInput } from '../outbox/outbox.repository.interface';

/**
 * Messages to publish once the log row is saved, built from its id (the
 * event id consumers receive). They are written in the same transaction.
 */
export type OutboxFor = (logId: number) => OutboxMessageInput[];

/** Which statuses a conditional update accepts the row in */
export type StatusCondition = { in: string[] } | { notIn: string[] };

export interface LoggingRepositoryInterface {
  create(data: Partial<LogDto>, outbox?: OutboxFor): Promise<number>;
  update(id: number, data: Partial<LogDto>, outbox?: OutboxFor): Promise<void>;
  /**
   * Updates the row only while its status meets `status`, in a single
   * statement, and says whether it did. Two concurrent callers never both
   * get true, which makes it a claim on the row.
   */
  updateIfStatus(
    id: number,
    status: StatusCondition,
    data: Partial<LogDto>,
  ): Promise<boolean>;
  findByContactInfo(contactInfo: string): Promise<LogDto[]>;
  findByIdempotencyKey(idempotencyKey: string): Promise<LogDto | null>;
}
