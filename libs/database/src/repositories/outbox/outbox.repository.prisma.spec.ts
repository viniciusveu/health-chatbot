import { OutboxRepositoryPrisma } from './outbox.repository.prisma';
import { PrismaService } from '@app/database/prisma.service';
import type { PendingOutboxMessage } from './outbox.repository.interface';

const message = (id: number, attempts = 0): PendingOutboxMessage => ({
  id,
  queue: 'chatbot_queue',
  pattern: 'appointment-created',
  payload: { eventId: id },
  attempts,
});

/** A PrismaService whose transaction runs on a fake client. */
function buildPrisma(due: PendingOutboxMessage[]) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue(due),
    outboxMessage: { update: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
    outboxMessage: { deleteMany: jest.fn() },
  };
  return {
    tx,
    prisma,
    repository: new OutboxRepositoryPrisma(prisma as unknown as PrismaService),
  };
}

const retryDelay = (attempts: number) => attempts * 1_000;
const describeFailure = (error: unknown) => `described ${error}`;

describe('OutboxRepositoryPrisma', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-10T12:00:00Z') });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('locks due rows in id order, skipping rows another relay holds', async () => {
    const { tx, repository } = buildPrisma([]);

    await repository.relayBatch(20, jest.fn(), retryDelay, describeFailure);

    const sql = (tx.$queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).toContain('published_at IS NULL AND available_at <= now()');
    expect(sql).toContain('ORDER BY id');
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(tx.$queryRaw.mock.calls[0][1]).toBe(20);
  });

  it('publishes every due message and marks it as published', async () => {
    const { tx, repository } = buildPrisma([message(1), message(2)]);
    const publish = jest.fn().mockResolvedValue(undefined);

    const result = await repository.relayBatch(
      20,
      publish,
      retryDelay,
      describeFailure,
    );

    expect(result).toEqual({ published: 2 });
    expect(publish.mock.calls.map(([m]) => m.id)).toEqual([1, 2]);
    expect(tx.outboxMessage.update).toHaveBeenCalledWith({
      where: { id: 2 },
      data: { publishedAt: new Date('2026-12-10T12:00:00Z') },
    });
  });

  it('stops at the first failure and schedules that message for later', async () => {
    const { tx, repository } = buildPrisma([
      message(1),
      message(2, 2),
      message(3),
    ]);
    const brokerDown = new Error('broker down');
    const publish = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(brokerDown);

    const result = await repository.relayBatch(
      20,
      publish,
      retryDelay,
      describeFailure,
    );

    const retryAt = new Date('2026-12-10T12:00:03Z');
    expect(result).toEqual({
      published: 1,
      failed: { message: message(2, 2), error: brokerDown, retryAt },
    });
    // Message 3 waits, so the order of the messages is kept.
    expect(publish).toHaveBeenCalledTimes(2);
    expect(tx.outboxMessage.update).toHaveBeenLastCalledWith({
      where: { id: 2 },
      data: {
        attempts: 3,
        availableAt: retryAt,
        lastError: 'described Error: broker down',
      },
    });
  });

  it('gives the batch more time than the default transaction timeout', async () => {
    const { prisma, repository } = buildPrisma([]);

    await repository.relayBatch(20, jest.fn(), retryDelay, describeFailure);

    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 30_000,
    });
  });

  it('deletes messages published before a date', async () => {
    const { prisma, repository } = buildPrisma([]);
    prisma.outboxMessage.deleteMany.mockResolvedValue({ count: 4 });
    const before = new Date('2026-12-03T12:00:00Z');

    await expect(repository.deletePublishedBefore(before)).resolves.toBe(4);
    expect(prisma.outboxMessage.deleteMany).toHaveBeenCalledWith({
      where: { publishedAt: { lt: before } },
    });
  });
});
