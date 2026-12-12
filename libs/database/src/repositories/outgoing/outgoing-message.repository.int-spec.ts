import {
  DELIVERY_STATUS_RANK,
  DeliveryStatus,
  LogStatus,
} from '@app/shared/enums';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../../test/test-database';
import type { PrismaService } from '../../prisma.service';
import { MessageDeliveryRepositoryPrisma } from '../delivery/message-delivery.repository.prisma';
import type { SendOrderPolicy } from './outgoing-message.repository.interface';
import { OutgoingMessageRepositoryPrisma } from './outgoing-message.repository.prisma';

/**
 * The send gate's queries against a real Postgres (npm run test:int): which
 * message of each patient may go, and when.
 */
describe('OutgoingMessageRepositoryPrisma (Postgres)', () => {
  const ANA = '+5511111111111';
  const BIA = '+5522222222222';
  const policy: SendOrderPolicy = {
    maxWaitMs: 30_000,
    lookbackMs: 5 * 60 * 1000,
    waitForDelivery: true,
  };

  let database: TestDatabase;
  let prisma: PrismaService;
  let queue: OutgoingMessageRepositoryPrisma;
  let deliveries: MessageDeliveryRepositoryPrisma;

  beforeAll(async () => {
    database = await createTestDatabase();
    prisma = database.prisma;
    queue = new OutgoingMessageRepositoryPrisma(prisma);
    deliveries = new MessageDeliveryRepositoryPrisma(prisma);
  });

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(async () => {
    await prisma.$executeRaw`TRUNCATE "OutgoingMessage", "MessageDelivery", "MessageLog" CASCADE`;
  });

  /** A MessageLog row of `patient`, received now unless said otherwise */
  async function row(
    patient: string,
    status: LogStatus,
    change: {
      receivedAt?: Date;
      sid?: string;
      sentAt?: Date;
      msgError?: string;
    } = {},
  ): Promise<number> {
    const created = await prisma.messageLog.create({
      data: {
        type: 'info',
        status,
        patientPhone: patient,
        receivedAt: change.receivedAt ?? new Date(),
        sid: change.sid,
        sentAt: change.sentAt,
        msgError: change.msgError,
      },
    });
    return created.id;
  }

  /** A row whose message chatbot-core wrote, queued for the gate */
  async function queued(patient: string): Promise<number> {
    const id = await row(patient, LogStatus.EVENT_PROCESSED);
    await expect(
      queue.enqueue({ eventId: id, contact: patient, body: `message ${id}` }),
    ).resolves.toBe('queued');
    return id;
  }

  const next = async (change: Partial<SendOrderPolicy> = {}, exclude = []) =>
    (await queue.nextToSend(20, { ...policy, ...change }, exclude)).map(
      (message) => message.eventId,
    );

  const secondsAgo = (seconds: number) => new Date(Date.now() - seconds * 1000);

  describe('enqueue', () => {
    it('queues a message once, and says why it did not queue a copy', async () => {
      const id = await row(ANA, LogStatus.EVENT_PROCESSED);
      const message = { eventId: id, contact: ANA, body: 'Olá' };

      await expect(queue.enqueue(message)).resolves.toBe('queued');
      await expect(queue.enqueue(message)).resolves.toBe('duplicate');

      const sent = await row(ANA, LogStatus.MESSAGE_SENT, { sid: 'SM1' });
      await expect(queue.enqueue({ ...message, eventId: sent })).resolves.toBe(
        'done',
      );
      // A copy of a message the gate skipped as no longer applying
      const skipped = await row(ANA, LogStatus.EVENT_SKIPPED);
      await expect(
        queue.enqueue({ ...message, eventId: skipped }),
      ).resolves.toBe('done');
      await expect(
        queue.enqueue({ ...message, eventId: 999_999 }),
      ).resolves.toBe('missing');
    });

    it('keeps the trace context', async () => {
      const id = await row(ANA, LogStatus.EVENT_PROCESSED);
      const traceContext = {
        traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
      };
      await queue.enqueue({
        eventId: id,
        contact: ANA,
        body: 'Olá',
        traceContext,
      });

      const [message] = await queue.nextToSend(20, policy, []);
      expect(message).toMatchObject({
        eventId: id,
        contact: ANA,
        body: 'Olá',
        traceContext,
        fromEvent: true,
        status: LogStatus.EVENT_PROCESSED,
      });
    });

    it('marks whether an event caused the message, for the gate to check it again', async () => {
      const reply = await row(ANA, LogStatus.MESSAGE_PROCESSED);
      await queue.enqueue({ eventId: reply, contact: ANA, body: 'Confirmada' });

      const [message] = await queue.nextToSend(20, policy, []);
      expect(message).toMatchObject({ eventId: reply, fromEvent: false });
    });
  });

  describe('nextToSend', () => {
    it("offers only a patient's oldest message, even when a later one was queued first", async () => {
      const first = await row(ANA, LogStatus.EVENT_PROCESSED);
      const second = await queued(ANA);
      await queue.enqueue({ eventId: first, contact: ANA, body: 'first' });

      await expect(next()).resolves.toEqual([first]);

      // The gate sent it.
      await queue.remove(first);
      await prisma.messageLog.update({
        where: { id: first },
        data: {
          status: LogStatus.MESSAGE_SENT,
          sid: 'SM1',
          sentAt: new Date(),
        },
      });
      await expect(next({ waitForDelivery: false })).resolves.toEqual([second]);
    });

    it('holds a message while an earlier event of the patient is still being written', async () => {
      const earlier = await row(ANA, LogStatus.EVENT_PROCESSING);
      await queued(ANA);

      await expect(next()).resolves.toEqual([]);

      await prisma.messageLog.update({
        where: { id: earlier },
        data: { status: LogStatus.EVENT_SKIPPED },
      });
      await expect(next()).resolves.toHaveLength(1);
    });

    it.each([
      LogStatus.EVENT_RECEIVED,
      LogStatus.MESSAGE_RECEIVED,
      LogStatus.MESSAGE_PROCESSING,
      // Its message is on its way: in the outbox, or with the assistant
      LogStatus.EVENT_PROCESSED,
      LogStatus.MESSAGE_PROCESSED,
      LogStatus.MESSAGE_SENDING,
    ])('counts an earlier row in %s as unfinished', async (status) => {
      await row(ANA, status);
      await queued(ANA);

      await expect(next()).resolves.toEqual([]);
    });

    it('does not hold a message for an earlier row that failed', async () => {
      await row(ANA, LogStatus.EVENT_PROCESSED, { msgError: 'LLM down' });
      const id = await queued(ANA);

      await expect(next()).resolves.toEqual([id]);
    });

    it('does not hold a message for an earlier row older than the lookback', async () => {
      await row(ANA, LogStatus.MESSAGE_PROCESSED, {
        receivedAt: secondsAgo(6 * 60),
      });
      const id = await queued(ANA);

      await expect(next()).resolves.toEqual([id]);
    });

    it('never makes one patient wait for another', async () => {
      await row(ANA, LogStatus.EVENT_PROCESSING);
      await queued(ANA);
      const bia = await queued(BIA);

      await expect(next()).resolves.toEqual([bia]);
    });

    it('holds the next message until the previous one was delivered', async () => {
      await row(ANA, LogStatus.MESSAGE_SENT, {
        sid: 'SM1',
        sentAt: secondsAgo(2),
      });
      const id = await queued(ANA);

      await expect(next()).resolves.toEqual([]);

      await deliveries.record({
        sid: 'SM1',
        status: DeliveryStatus.SENT,
        rank: DELIVERY_STATUS_RANK[DeliveryStatus.SENT],
      });
      await expect(next()).resolves.toEqual([]);

      await deliveries.record({
        sid: 'SM1',
        status: DeliveryStatus.DELIVERED,
        rank: DELIVERY_STATUS_RANK[DeliveryStatus.DELIVERED],
      });
      await expect(next()).resolves.toEqual([id]);
    });

    it('lets the next message go when the previous one failed', async () => {
      await row(ANA, LogStatus.MESSAGE_SENT, {
        sid: 'SM1',
        sentAt: secondsAgo(2),
      });
      const id = await queued(ANA);
      await deliveries.record({
        sid: 'SM1',
        status: DeliveryStatus.UNDELIVERED,
        rank: DELIVERY_STATUS_RANK[DeliveryStatus.UNDELIVERED],
        errorCode: '63016',
      });

      await expect(next()).resolves.toEqual([id]);
    });

    it('does not wait for a delivery nothing reports', async () => {
      await row(ANA, LogStatus.MESSAGE_SENT, {
        sid: 'SM1',
        sentAt: secondsAgo(2),
      });
      const id = await queued(ANA);

      await expect(next({ waitForDelivery: false })).resolves.toEqual([id]);
    });

    it('stops waiting for a delivery once the previous message was sent long enough ago', async () => {
      await row(ANA, LogStatus.MESSAGE_SENT, {
        sid: 'SM1',
        sentAt: secondsAgo(31),
      });
      const id = await queued(ANA);

      await expect(next()).resolves.toEqual([id]);
    });

    it('stops waiting for an earlier row once the message has waited the limit', async () => {
      await row(ANA, LogStatus.EVENT_PROCESSING);
      const id = await queued(ANA);
      await prisma.$executeRaw`
        UPDATE "OutgoingMessage" SET created_at = now() - interval '31 seconds'
        WHERE event_id = ${id}`;

      const [message] = await queue.nextToSend(20, policy, []);
      expect(message.eventId).toBe(id);
      // From the database's clock, whatever the session's time zone
      expect(message.waitedMs).toBeGreaterThanOrEqual(31_000);
      expect(message.waitedMs).toBeLessThan(40_000);
    });

    it('still waits for the previous delivery after waiting the limit behind it', async () => {
      // Queued long ago behind a slow message, which was sent just now
      await row(ANA, LogStatus.MESSAGE_SENT, {
        sid: 'SM1',
        sentAt: secondsAgo(1),
      });
      const id = await queued(ANA);
      await prisma.$executeRaw`
        UPDATE "OutgoingMessage" SET created_at = now() - interval '45 seconds'
        WHERE event_id = ${id}`;

      await expect(next()).resolves.toEqual([]);
    });

    it.each([LogStatus.MESSAGE_SENT, LogStatus.EVENT_SKIPPED])(
      'offers at once a message whose row is already %s, to take it off',
      async (status) => {
        await row(ANA, LogStatus.EVENT_PROCESSING);
        const id = await queued(ANA);
        await prisma.messageLog.update({ where: { id }, data: { status } });

        await expect(next()).resolves.toEqual([id]);
      },
    );

    it('leaves out the messages the worker is sending, and the oldest go first', async () => {
      const ana = await queued(ANA);
      const bia = await queued(BIA);

      await expect(next()).resolves.toEqual([ana, bia]);
      await expect(next({}, [ana] as never)).resolves.toEqual([bia]);
    });
  });

  describe('MessageDelivery', () => {
    it('keeps the furthest status, whatever order the callbacks come in', async () => {
      const record = (status: DeliveryStatus) =>
        deliveries.record({
          sid: 'SM9',
          status,
          rank: DELIVERY_STATUS_RANK[status],
        });

      await expect(record(DeliveryStatus.DELIVERED)).resolves.toBe(true);
      await expect(record(DeliveryStatus.SENT)).resolves.toBe(false);
      await expect(record(DeliveryStatus.FAILED)).resolves.toBe(false);
      await expect(record(DeliveryStatus.READ)).resolves.toBe(true);
      await expect(record(DeliveryStatus.READ)).resolves.toBe(false);

      const saved = await prisma.messageDelivery.findUnique({
        where: { sid: 'SM9' },
      });
      expect(saved).toMatchObject({ status: DeliveryStatus.READ });
    });

    it('lets a delivery receipt replace a failure reported before it', async () => {
      const record = (status: DeliveryStatus) =>
        deliveries.record({
          sid: 'SM8',
          status,
          rank: DELIVERY_STATUS_RANK[status],
        });

      await record(DeliveryStatus.UNDELIVERED);
      await expect(record(DeliveryStatus.DELIVERED)).resolves.toBe(true);
    });
  });
});
