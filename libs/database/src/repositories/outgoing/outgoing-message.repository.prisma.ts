import type { PrismaService } from '@app/database/prisma.service';
import {
  DELIVERY_STATUS_RANK,
  DeliveryStatus,
  LogStatus,
} from '@app/shared/enums';
import type {
  EnqueueOutcome,
  MessageToSend,
  OutgoingMessageInput,
  OutgoingMessageRepositoryInterface,
  SendOrderPolicy,
} from './outgoing-message.repository.interface';

/**
 * The statuses of a row that may still lead to a WhatsApp: its event or
 * message is being handled, its message is on its way to the message-worker
 * (or to the assistant), or it is being sent. A row with an error never
 * leads to one.
 */
export const UNFINISHED_STATUSES: string[] = [
  LogStatus.EVENT_RECEIVED,
  LogStatus.EVENT_PROCESSING,
  LogStatus.EVENT_PROCESSED,
  LogStatus.MESSAGE_RECEIVED,
  LogStatus.MESSAGE_PROCESSING,
  LogStatus.MESSAGE_PROCESSED,
  LogStatus.MESSAGE_SENDING,
];

/**
 * A status from this rank on is final: the message was delivered (or read),
 * or it will never be. Either way the next one may go.
 */
export const FINAL_DELIVERY_RANK = Math.min(
  DELIVERY_STATUS_RANK[DeliveryStatus.DELIVERED],
  DELIVERY_STATUS_RANK[DeliveryStatus.UNDELIVERED],
  DELIVERY_STATUS_RANK[DeliveryStatus.FAILED],
);

export class OutgoingMessageRepositoryPrisma implements OutgoingMessageRepositoryInterface {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One statement: the message is queued only if its row exists and was not
   * sent yet, and only once (the event id is the key). The extra read, to
   * tell why nothing was queued, only happens for a copy.
   */
  async enqueue({
    eventId,
    contact,
    body,
    traceContext,
  }: OutgoingMessageInput): Promise<EnqueueOutcome> {
    const queued = await this.prisma.$executeRaw`
      INSERT INTO "OutgoingMessage" (event_id, contact, body, trace_context)
      SELECT id, ${contact}, ${body}, ${traceContext ? JSON.stringify(traceContext) : null}::jsonb
      FROM "MessageLog"
      WHERE id = ${eventId} AND status <> ${LogStatus.MESSAGE_SENT}
      ON CONFLICT (event_id) DO NOTHING`;
    if (queued === 1) {
      return 'queued';
    }

    const row = await this.prisma.messageLog.findUnique({
      where: { id: eventId },
      select: { status: true },
    });
    if (!row) {
      return 'missing';
    }
    return row.status === LogStatus.MESSAGE_SENT ? 'done' : 'duplicate';
  }

  /**
   * Per patient (contact), only the oldest message queued is a candidate,
   * so a later one never passes it. It may go when:
   *
   * - no earlier row of the patient, received within `lookbackMs`, may
   *   still lead to a message (chatbot-core is still writing it, say); and
   * - the last message sent to the patient has a final delivery status, or
   *   was sent more than `maxWaitMs` ago (only with `waitForDelivery`);
   * - or, either way, once it has waited `maxWaitMs` since it was queued.
   *
   * A candidate whose row was already sent (its removal failed) is returned
   * at once, for the gate to take it off the queue.
   *
   * MessageLog's times are `timestamp` columns holding UTC, so they are
   * compared with the current UTC time as a `timestamp` too, whatever the
   * session's time zone.
   */
  async nextToSend(
    limit: number,
    { maxWaitMs, lookbackMs, waitForDelivery }: SendOrderPolicy,
    exclude: number[],
  ): Promise<MessageToSend[]> {
    const maxWait = maxWaitMs / 1000;
    const lookback = lookbackMs / 1000;
    return this.prisma.$queryRaw<MessageToSend[]>`
      WITH heads AS (
        SELECT DISTINCT ON (contact)
          event_id, contact, body, trace_context, created_at
        FROM "OutgoingMessage"
        ORDER BY contact, event_id
      )
      SELECT h.event_id AS "eventId", h.contact, h.body,
        h.trace_context AS "traceContext", h.created_at AS "createdAt",
        m.status, m.context_type AS "contextType",
        m.appointment_id AS "appointmentId", m.received_at AS "receivedAt"
      FROM heads h
      JOIN "MessageLog" m ON m.id = h.event_id
      WHERE h.event_id <> ALL(${exclude}::int[])
        AND (
          m.status = ${LogStatus.MESSAGE_SENT}
          OR h.created_at <= now() - make_interval(secs => ${maxWait})
          OR (
            NOT EXISTS (
              SELECT 1 FROM "MessageLog" e
              WHERE e.patient_phone = h.contact
                AND e.id < h.event_id
                AND e.msg_error IS NULL
                AND e.status = ANY(${UNFINISHED_STATUSES}::text[])
                AND e.received_at >
                  (now() AT TIME ZONE 'UTC') - make_interval(secs => ${lookback})
            )
            AND NOT (${waitForDelivery}::boolean AND EXISTS (
              SELECT 1
              FROM (
                SELECT p.sid, p.sent_at FROM "MessageLog" p
                WHERE p.patient_phone = h.contact
                  AND p.id <> h.event_id
                  AND p.status = ${LogStatus.MESSAGE_SENT}
                  AND p.sid IS NOT NULL
                  AND p.msg_error IS NULL
                ORDER BY p.sent_at DESC NULLS LAST
                LIMIT 1
              ) previous
              LEFT JOIN "MessageDelivery" d ON d.sid = previous.sid
              WHERE COALESCE(d.rank, 0) < ${FINAL_DELIVERY_RANK}
                AND previous.sent_at >
                  (now() AT TIME ZONE 'UTC') - make_interval(secs => ${maxWait})
            ))
          )
        )
      ORDER BY h.event_id
      LIMIT ${limit}`;
  }

  async remove(eventId: number): Promise<void> {
    await this.prisma.$executeRaw`
      DELETE FROM "OutgoingMessage" WHERE event_id = ${eventId}`;
  }
}
