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

export interface RelayBatchResult {
  published: number;
  /** The message whose publish failed, which ended the batch */
  failed?: { message: PendingOutboxMessage; error: unknown; retryAt: Date };
}

export interface OutboxRepositoryInterface {
  /**
   * Publishes up to `limit` due messages in id order and records each
   * outcome. The rows stay locked (FOR UPDATE SKIP LOCKED) until the batch
   * ends, so relays in several replicas never publish the same row at the
   * same time. The first failure ends the batch: the broker is most likely
   * down, and the next messages would only wait for the same timeout.
   */
  relayBatch(
    limit: number,
    publish: (message: PendingOutboxMessage) => Promise<void>,
    retryDelayMs: (attempts: number) => number,
    describeFailure: (error: unknown) => string,
  ): Promise<RelayBatchResult>;

  /** Deletes messages published before `date`; returns how many. */
  deletePublishedBefore(date: Date): Promise<number>;
}
