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
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
    },
    $executeRaw: jest.fn(),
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
    it('with a claim token, updates the row only while that claim holds it', async () => {
      const { tx, repository } = buildPrisma();
      const outbox = () => [
        { queue: 'message_worker_queue', pattern: 'send-message', payload: {} },
      ];

      await repository.update(7, { status: 'event_processed' }, outbox, 'tk');

      expect(tx.messageLog.update).toHaveBeenCalledWith({
        data: { status: 'event_processed' },
        where: { id: 7, claimToken: 'tk' },
      });
    });

    it('says so, and saves no outbox message, when the claim was taken over', async () => {
      const { tx, repository } = buildPrisma();
      tx.messageLog.update.mockRejectedValueOnce(
        Object.assign(new Error('No record was found for an update.'), {
          code: 'P2025',
        }),
      );

      await expect(
        repository.update(7, { status: 'event_processed' }, () => [], 'tk'),
      ).rejects.toThrow(
        'Row 7: the claim was taken over, the outcome was not saved',
      );
      expect(tx.outboxMessage.createMany).not.toHaveBeenCalled();
    });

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

  /** The SQL text of a raw statement, with its parameters as $ */
  const sqlOf = (call: unknown[]) =>
    (call[0] as string[]).join('$').replace(/\s+/g, ' ');

  describe('claim', () => {
    it('claims the row with a lease computed by the database', async () => {
      const { prisma, repository } = buildPrisma();
      prisma.$executeRaw.mockResolvedValue(1);

      await expect(
        repository.claim(
          7,
          { in: ['event_received'] },
          'event_processing',
          120_000,
        ),
      ).resolves.toEqual({ outcome: 'claimed', token: expect.any(String) });

      const [call] = prisma.$executeRaw.mock.calls;
      expect(sqlOf(call)).toContain(
        'claimed_until = now() + make_interval(secs => $)',
      );
      // Takes over a claim whose lease ran out, or that had none.
      expect(sqlOf(call)).toContain(
        "COALESCE(claimed_until, '-infinity') < now()",
      );
      expect(sqlOf(call)).toContain('claim_token = $::uuid');
      expect(call.slice(1)).toEqual(
        expect.arrayContaining(['event_processing', 120, 7]),
      );
      expect(prisma.messageLog.findUnique).not.toHaveBeenCalled();
    });

    it('answers held while another consumer is in that status', async () => {
      const { prisma, repository } = buildPrisma();
      prisma.$executeRaw.mockResolvedValue(0);
      prisma.messageLog.findUnique.mockResolvedValue({
        status: 'message_sending',
      });

      await expect(
        repository.claim(
          7,
          { notIn: ['message_sending', 'message_sent'] },
          'message_sending',
          120_000,
        ),
      ).resolves.toEqual({ outcome: 'held' });
    });

    it.each([
      [{ status: 'message_sent' }, 'done'],
      [null, 'missing'],
    ])(
      'answers by the row when the claim fails (%p: %s)',
      async (row, outcome) => {
        const { prisma, repository } = buildPrisma();
        prisma.$executeRaw.mockResolvedValue(0);
        prisma.messageLog.findUnique.mockResolvedValue(row);

        await expect(
          repository.claim(
            7,
            { notIn: ['message_sending', 'message_sent'] },
            'message_sending',
            120_000,
          ),
        ).resolves.toEqual({ outcome });
      },
    );

    it('refuses a missing id', async () => {
      const { prisma, repository } = buildPrisma();

      await expect(
        repository.claim(
          undefined,
          { in: ['event_received'] },
          'event_processing',
          120_000,
        ),
      ).rejects.toThrow('integer id');
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('gives each claim its own token', async () => {
      const { prisma, repository } = buildPrisma();
      prisma.$executeRaw.mockResolvedValue(1);
      const claim = () =>
        repository.claim(7, { in: ['a'] }, 'b', 60_000) as Promise<{
          token: string;
        }>;

      const [first, second] = [await claim(), await claim()];

      expect(first.token).not.toBe(second.token);
    });
  });

  describe('renewClaim', () => {
    it('extends the lease only while the token is the current claim', async () => {
      const { prisma, repository } = buildPrisma();
      prisma.$executeRaw.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

      await expect(repository.renewClaim(7, 'token-a', 60_000)).resolves.toBe(
        true,
      );
      await expect(repository.renewClaim(7, 'token-a', 60_000)).resolves.toBe(
        false,
      );

      const [call] = prisma.$executeRaw.mock.calls;
      expect(sqlOf(call)).toContain('WHERE id = $ AND claim_token = $::uuid');
      expect(call.slice(1)).toEqual([60, 7, 'token-a']);
    });
  });

  describe('findById', () => {
    it('reads the row, or null when there is none', async () => {
      const { prisma, repository } = buildPrisma();
      prisma.messageLog.findUnique
        .mockResolvedValueOnce({ id: 7 })
        .mockResolvedValueOnce(null);

      await expect(repository.findById(7)).resolves.toEqual({ id: 7 });
      await expect(repository.findById(8)).resolves.toBeNull();
      expect(prisma.messageLog.findUnique).toHaveBeenCalledWith({
        where: { id: 7 },
      });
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
