import { LogDto } from '@app/shared/dtos';
import type { OutboxFor } from '../outbox/outbox.repository.interface';

/** Which statuses a claim accepts the row in */
export type StatusCondition = { in: string[] } | { notIn: string[] };

/**
 * The outcome of a claim:
 * - `claimed`: this consumer now holds the row, until the lease runs out;
 * - `held`: another consumer holds it and its lease is still running (it is
 *   working on the row, or died doing so);
 * - `done`: the row is past this step, or does not exist.
 */
export type ClaimResult = 'claimed' | 'held' | 'done';

export interface LoggingRepositoryInterface {
  create(data: Partial<LogDto>, outbox?: OutboxFor): Promise<number>;
  update(id: number, data: Partial<LogDto>, outbox?: OutboxFor): Promise<void>;
  /**
   * Moves the row to status `to` for `leaseMs`, in a single statement, while
   * its status meets `from`. It also takes over a row already in `to` whose
   * lease ran out: the consumer that claimed it died. Two concurrent callers
   * never both get `claimed`. Times come from the database's clock.
   */
  claim(
    id: number,
    from: StatusCondition,
    to: string,
    leaseMs: number,
  ): Promise<ClaimResult>;
  findByContactInfo(contactInfo: string): Promise<LogDto[]>;
  findByIdempotencyKey(idempotencyKey: string): Promise<LogDto | null>;
}
