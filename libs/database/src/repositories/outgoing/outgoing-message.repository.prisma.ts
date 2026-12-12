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
 * The statuses of a row whose message will not go (again): it was sent, or
 * skipped as no longer applying. A copy queued later is dropped.
 */
export const FINISHED_STATUSES: string[] = [
  LogStatus.MESSAGE_SENT,
  LogStatus.EVENT_SKIPPED,
];

/** The statuses of a row an event caused, before its message is sent */
const EVENT_STATUSES: string[] = [
  LogStatus.EVENT_RECEIVED,
  LogStatus.EVENT_PROCESSING,
  LogStatus.EVENT_PROCESSED,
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
   * One statement: the message is queued only if its row exists and was
   * neither sent nor skipped, and only once (the event id is the key). The
   * extra read, to tell why nothing was queued, only happens for a copy.
   */
  async enqueue({
    eventId,
    contact,
    body,
    traceContext,
  }: OutgoingMessageInput): Promise<EnqueueOutcome> {
    const queued = await this.prisma.$executeRaw`
      INSERT INTO "OutgoingMessage"
        (event_id, contact, body, from_event, trace_context)
      SELECT id, ${contact}, ${body},
        status = ANY(${EVENT_STATUSES}::text[]),
        ${traceContext ? JSON.stringify(traceContext) : null}::jsonb
      FROM "MessageLog"
      WHERE id = ${eventId} AND status <> ALL(${FINISHED_STATUSES}::text[])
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
    return FINISHED_STATUSES.includes(row.status) ? 'done' : 'duplicate';
  }

  /**
   * Per patient (contact), only the oldest message queued is a candidate,
   * so a later one never passes it. It may go when both hold:
   *
   * - no earlier row of the patient, received within `lookbackMs`, may
   *   still lead to a message (chatbot-core is still writing it, say), or
   *   it has waited `maxWaitMs` since it was queued;
   * - the last message sent to the patient has a final delivery status, or
   *   was sent more than `maxWaitMs` ago (only with `waitForDelivery`).
   *
   * The second wait counts from the previous send, not from when this one
   * was queued: messages that waited behind a slow one still go out one
   * delivery apart. A candidate whose row is finished (sent or skipped,
   * and its removal failed) is returned at once, for the gate to take it
   * off the queue.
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
          event_id, contact, body, from_event, trace_context, created_at
        FROM "OutgoingMessage"
        ORDER BY contact, event_id
      )
      SELECT h.event_id AS "eventId", h.contact, h.body,
        h.from_event AS "fromEvent", h.trace_context AS "traceContext",
        floor(extract(epoch FROM now() - h.created_at) * 1000)::int
          AS "waitedMs",
        m.status, m.context_type AS "contextType",
        m.appointment_id AS "appointmentId", m.received_at AS "receivedAt"
      FROM heads h
      JOIN "MessageLog" m ON m.id = h.event_id
      WHERE h.event_id <> ALL(${exclude}::int[])
        AND (
          m.status = ANY(${FINISHED_STATUSES}::text[])
          OR (
            (
              h.created_at <= now() - make_interval(secs => ${maxWait})
              OR NOT EXISTS (
                SELECT 1 FROM "MessageLog" e
                WHERE e.patient_phone = h.contact
                  AND e.id < h.event_id
                  AND e.msg_error IS NULL
                  AND e.status = ANY(${UNFINISHED_STATUSES}::text[])
                  AND e.received_at >
                    (now() AT TIME ZONE 'UTC') - make_interval(secs => ${lookback})
              )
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
