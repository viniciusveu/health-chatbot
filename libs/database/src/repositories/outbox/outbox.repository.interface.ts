/** A message to publish once the transaction that wrote it commits. */
export interface OutboxMessageInput {
  /** RabbitMQ queue (QueuesEnum) */
  queue: string;
  /** Nest event pattern, as in ClientProxy.emit(pattern, payload) */
  pattern: string;
  payload: Record<string, unknown>;
}

export interface PendingOutboxMessage extends OutboxMessageInput {
  id: number;
  /** Failed attempts so far */
  attempts: number;
}

/**
 * Times are computed by Postgres (now()), never by the app's clock, so a
 * server whose clock drifts cannot shorten or stretch a backoff.
 */
export interface OutboxRepositoryInterface {
  /**
   * Claims up to `limit` due messages, oldest first, in one short statement:
   * their available_at moves `leaseMs` ahead, so no other relay sees them as
   * due while this one publishes them, and the publish runs outside any
   * transaction. Rows another relay is claiming at the same moment are
   * skipped (FOR UPDATE SKIP LOCKED). If the relay dies, its messages are
   * due again when the lease ends.
   */
  claimDue(limit: number, leaseMs: number): Promise<PendingOutboxMessage[]>;

  markPublished(id: number): Promise<void>;

  /**
   * Records a failed attempt and its error; the message is due again in
   * `retryInMs`. Returns when.
   */
  markFailed(id: number, retryInMs: number, lastError: string): Promise<Date>;

  /** Ends the lease of claimed messages that were not attempted. */
  release(ids: number[]): Promise<void>;

  /** Deletes messages published more than `ageMs` ago; returns how many. */
  deletePublishedOlderThan(ageMs: number): Promise<number>;
}
