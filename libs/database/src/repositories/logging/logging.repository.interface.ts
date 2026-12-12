import { LogDto } from '@app/shared/dtos';
import type { OutboxFor } from '../outbox/outbox.repository.interface';

/** Which statuses a claim accepts the row in */
export type StatusCondition = { in: string[] } | { notIn: string[] };

/**
 * The outcome of a claim:
 * - `claimed`: this consumer now holds the row until the lease runs out,
 *   and can renew it with `token`;
 * - `held`: another consumer holds it and its lease is still running (it is
 *   working on the row, or died doing so);
 * - `done`: the row is past this step;
 * - `missing`: there is no such row.
 */
export type Claim =
  | { outcome: 'claimed'; token: string }
  | { outcome: 'held' | 'done' | 'missing' };

export interface LoggingRepositoryInterface {
  create(data: Partial<LogDto>, outbox?: OutboxFor): Promise<number>;
  /**
   * With `claimToken`, updates the row only while that claim still holds
   * it (fencing), and throws otherwise: a consumer whose claim was taken
   * over cannot overwrite the outcome of the one that took it.
   */
  update(
    id: number,
    data: Partial<LogDto>,
    outbox?: OutboxFor,
    claimToken?: string,
  ): Promise<void>;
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
  ): Promise<Claim>;
  /**
   * Extends the claim's lease to `leaseMs` from now, if it is still the
   * claim identified by `token`, and says whether it was.
   */
  renewClaim(id: number, token: string, leaseMs: number): Promise<boolean>;
  findByContactInfo(contactInfo: string): Promise<LogDto[]>;
  findByIdempotencyKey(idempotencyKey: string): Promise<LogDto | null>;
  findById(id: number): Promise<LogDto | null>;
}
