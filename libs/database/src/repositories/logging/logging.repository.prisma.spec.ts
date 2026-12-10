import { LoggingRepositoryPrisma } from './logging.repository.prisma';
import { PrismaService } from '@app/database/prisma.service';

function buildPrisma() {
  const tx = {
    messageLog: {
      create: jest.fn().mockResolvedValue({ id: 41 }),
      update: jest.fn().mockResolvedValue({}),
    },
    outboxMessage: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const prisma = {
    $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
    messageLog: {
      create: jest.fn().mockResolvedValue({ id: 40 }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  return {
    tx,
    prisma,
    repository: new LoggingRepositoryPrisma(prisma as unknown as PrismaService),
  };
}

describe('LoggingRepositoryPrisma', () => {
  describe('create', () => {
    it('saves a log without a transaction when there is nothing to publish', async () => {
      const { prisma, repository } = buildPrisma();

      await expect(
        repository.create({ status: 'event_received' }),
      ).resolves.toBe(40);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('saves the log and its outbox messages in one transaction', async () => {
      const { tx, prisma, repository } = buildPrisma();

      const id = await repository.create(
        { status: 'event_received' },
        (logId) => [
          {
            queue: 'chatbot_queue',
            pattern: 'appointment-created',
            payload: { eventId: logId },
          },
        ],
      );

      expect(id).toBe(41);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.messageLog.create).not.toHaveBeenCalled();
      expect(tx.outboxMessage.createMany).toHaveBeenCalledWith({
        data: [
          {
            queue: 'chatbot_queue',
            pattern: 'appointment-created',
            payload: { eventId: 41 },
          },
        ],
      });
    });

    it('fails, saving nothing, when the outbox messages cannot be saved', async () => {
      const { tx, repository } = buildPrisma();
      tx.outboxMessage.createMany.mockRejectedValue(new Error('db error'));

      // Prisma rolls back the log row when the callback rejects.
      await expect(
        repository.create({}, () => [
          { queue: 'chatbot_queue', pattern: 'p', payload: {} },
        ]),
      ).rejects.toThrow('db error');
    });
  });

  describe('update', () => {
    it('updates without a transaction when there is nothing to publish', async () => {
      const { prisma, repository } = buildPrisma();

      await repository.update(7, { status: 'event_processed' });

      expect(prisma.messageLog.update).toHaveBeenCalledWith({
        data: { status: 'event_processed' },
        where: { id: 7 },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('updates the log and saves its outbox messages in one transaction', async () => {
      const { tx, prisma, repository } = buildPrisma();

      await repository.update(7, { status: 'event_processed' }, (logId) => [
        {
          queue: 'message_worker_queue',
          pattern: 'send-message',
          payload: { eventId: logId },
        },
      ]);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.messageLog.update).not.toHaveBeenCalled();
      expect(tx.messageLog.update).toHaveBeenCalledWith({
        data: { status: 'event_processed' },
        where: { id: 7 },
      });
      expect(tx.outboxMessage.createMany).toHaveBeenCalledWith({
        data: [
          {
            queue: 'message_worker_queue',
            pattern: 'send-message',
            payload: { eventId: 7 },
          },
        ],
      });
    });
  });

  describe('updateIfStatus', () => {
    it('updates only a row still in the given status', async () => {
      const { prisma, repository } = buildPrisma();
      prisma.messageLog.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        repository.updateIfStatus(
          7,
          { in: ['event_received'] },
          { status: 'event_processing' },
        ),
      ).resolves.toBe(true);
      expect(prisma.messageLog.updateMany).toHaveBeenCalledWith({
        where: { id: 7, status: { in: ['event_received'] } },
        data: { status: 'event_processing' },
      });
    });

    it('returns false when the row had already left that status', async () => {
      const { prisma, repository } = buildPrisma();
      prisma.messageLog.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        repository.updateIfStatus(7, { notIn: ['message_sent'] }, {}),
      ).resolves.toBe(false);
    });

    it('refuses a missing id instead of updating every row in that status', async () => {
      const { prisma, repository } = buildPrisma();

      await expect(
        repository.updateIfStatus(undefined, { in: ['event_received'] }, {}),
      ).rejects.toThrow('integer id');
      expect(prisma.messageLog.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('findByContactInfo', () => {
    it('returns the logs in id order, so the last one is the latest', async () => {
      const { prisma, repository } = buildPrisma();

      await repository.findByContactInfo('11999990000');

      expect(prisma.messageLog.findMany).toHaveBeenCalledWith({
        where: { contactInfo: '11999990000', msgError: null },
        orderBy: { id: 'asc' },
      });
    });
  });
});
