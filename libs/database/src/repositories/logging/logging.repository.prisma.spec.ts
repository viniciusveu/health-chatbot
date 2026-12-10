import { LoggingRepositoryPrisma } from './logging.repository.prisma';
import { PrismaService } from '@app/database/prisma.service';

function buildPrisma() {
  const tx = {
    messageLog: { create: jest.fn().mockResolvedValue({ id: 41 }) },
    outboxMessage: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const prisma = {
    $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
    messageLog: {
      create: jest.fn().mockResolvedValue({ id: 40 }),
      updateMany: jest.fn(),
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

  describe('updateIfStatus', () => {
    it('updates only a row still in the given status', async () => {
      const { prisma, repository } = buildPrisma();
      prisma.messageLog.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        repository.updateIfStatus(7, 'event_received', {
          status: 'event_processing',
        }),
      ).resolves.toBe(true);
      expect(prisma.messageLog.updateMany).toHaveBeenCalledWith({
        where: { id: 7, status: 'event_received' },
        data: { status: 'event_processing' },
      });
    });

    it('returns false when the row had already left that status', async () => {
      const { prisma, repository } = buildPrisma();
      prisma.messageLog.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        repository.updateIfStatus(7, 'event_received', {}),
      ).resolves.toBe(false);
    });

    it('refuses a missing id instead of updating every row in that status', async () => {
      const { prisma, repository } = buildPrisma();

      await expect(
        repository.updateIfStatus(undefined, 'event_received', {}),
      ).rejects.toThrow('integer id');
      expect(prisma.messageLog.updateMany).not.toHaveBeenCalled();
    });
  });
});
