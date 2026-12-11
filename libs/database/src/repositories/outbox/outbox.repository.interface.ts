import type { TraceHeaders } from '@app/telemetry/propagation';

/** A message to publish once the transaction that wrote it commits. */
export interface OutboxMessageInput {
  /** RabbitMQ queue (QueuesEnum) */
  queue: string;
  /** Nest event pattern, as in ClientProxy.emit(pattern, payload) */
  pattern: string;
  payload: Record<string, unknown>;
}

/**
 * Messages to publish once a row is saved, built from the new row's id. The
 * repository writes them in the same transaction as the row.
 */
export type OutboxFor = (id: number) => OutboxMessageInput[];

/** A message a relay claimed and is about to publish. */
export interface PendingOutboxMessage extends OutboxMessageInput {
  id: number;
  /** Failed attempts so far */
  attempts: number;
  /** The trace of the code that saved it (see saveOutbox), if any */
  traceContext: TraceHeaders | null;
  /**
   * Identifies the claim. Rescheduling or releasing the message only works
   * while it is still this claim, so a relay whose lease ran out cannot
   * undo the claim of the relay that took the message over.
   */
  leaseToken: string;
}

/** The fields that identify a message and its claim */
export type ClaimedMessage = Pick<PendingOutboxMessage, 'id' | 'leaseToken'>;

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

  /**
   * Records the publish. Not tied to the claim: the message did go out,
   * even if a late relay reports it.
   */
  markPublished(id: number): Promise<void>;

  /**
   * Records a failed attempt and its error; the message is due again in
   * `retryInMs`. Returns when, or undefined if the claim was lost.
   */
  markFailed(
    message: ClaimedMessage,
    retryInMs: number,
    lastError: string,
  ): Promise<Date | undefined>;

  /** Makes claimed messages that were not attempted due again now. */
  release(messages: ClaimedMessage[]): Promise<void>;

  /** Deletes messages published more than `ageMs` ago; returns how many. */
  deletePublishedOlderThan(ageMs: number): Promise<number>;
}
