/** A WhatsApp the message-worker was asked to send (see SendGate) */
export interface OutgoingMessageInput {
  /** Its MessageLog row */
  eventId: number;
  /** The patient's WhatsApp number in E.164 */
  contact: string;
  body: string;
  /** W3C trace context of the code that queued it */
  traceContext?: Record<string, string>;
}

/**
 * What queueing a message did: `queued`; `duplicate` when it was already
 * waiting; `done` when its row was already sent, or skipped as no longer
 * applying; `missing` when there is no MessageLog row for it.
 */
export type EnqueueOutcome = 'queued' | 'duplicate' | 'done' | 'missing';

/** A queued message whose turn has come, with what its row says about it */
export interface MessageToSend {
  eventId: number;
  contact: string;
  body: string;
  traceContext: Record<string, string> | null;
  /**
   * How long it has been queued, from the database's clock (a timestamptz
   * read through the driver adapter is off by the session's UTC offset)
   */
  waitedMs: number;
  /** Whether an event caused it (see OutgoingMessage.fromEvent) */
  fromEvent: boolean;
  /** Its MessageLog row's status, context and appointment */
  status: string;
  contextType: string | null;
  appointmentId: number | null;
  receivedAt: Date | null;
}

/** When a patient's next message may go (see SendGate) */
export interface SendOrderPolicy {
  /**
   * The longest a message waits for an earlier row of the patient, counted
   * from when it was queued, and for the previous message's delivery,
   * counted from when that one was sent
   */
  maxWaitMs: number;
  /** How far back a patient's unfinished rows still hold a message */
  lookbackMs: number;
  /** Whether to wait for the previous message's delivery status */
  waitForDelivery: boolean;
}

export interface OutgoingMessageRepositoryInterface {
  /** Queues a message for its turn; a second copy is not queued again */
  enqueue(message: OutgoingMessageInput): Promise<EnqueueOutcome>;
  /**
   * The messages that may go now: per patient, the oldest one queued, when
   * the patient has no earlier message on its way and the previous one sent
   * was delivered, each wait up to the policy's limit. Oldest first, at
   * most `limit`, leaving out `exclude` (the ones this worker is sending).
   */
  nextToSend(
    limit: number,
    policy: SendOrderPolicy,
    exclude: number[],
  ): Promise<MessageToSend[]>;
  /** Takes a message off the queue once it was sent, failed or skipped */
  remove(eventId: number): Promise<void>;
}
