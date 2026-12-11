import { FeedbackRepositoryPrisma } from './feedback.repository.prisma';
import { PrismaService } from '@app/database/prisma.service';
import type { Feedback } from '../../generated/prisma/client';

function buildPrisma() {
  const tx = {
    feedback: { create: jest.fn().mockResolvedValue({ id: 8 }) },
    outboxMessage: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const prisma = {
    $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
    feedback: {
      create: jest.fn().mockResolvedValue({ id: 7 }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  return {
    tx,
    prisma,
    repository: new FeedbackRepositoryPrisma(
      prisma as unknown as PrismaService,
    ),
  };
}

const rating = { appointmentId: 2, rating: 5 } as Feedback;

describe('FeedbackRepositoryPrisma', () => {
  it('saves a rating without a transaction when there is nothing to publish', async () => {
    const { prisma, repository } = buildPrisma();

    await expect(repository.create(rating)).resolves.toBe(7);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('saves the rating and its outbox messages in one transaction', async () => {
    const { tx, prisma, repository } = buildPrisma();

    const id = await repository.create(rating, (feedbackId) => [
      {
        queue: 'integrations_queue',
        pattern: 'feedback-received',
        payload: { feedbackId },
      },
    ]);

    expect(id).toBe(8);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.feedback.create).not.toHaveBeenCalled();
    expect(tx.feedback.create).toHaveBeenCalledWith({ data: rating });
    expect(tx.outboxMessage.createMany).toHaveBeenCalledWith({
      data: [
        {
          queue: 'integrations_queue',
          pattern: 'feedback-received',
          payload: { feedbackId: 8 },
        },
      ],
    });
  });

  it('does not save the rating when its outbox messages fail', async () => {
    const { tx, repository } = buildPrisma();
    tx.outboxMessage.createMany.mockRejectedValueOnce(new Error('db down'));

    await expect(
      repository.create(rating, () => [
        {
          queue: 'integrations_queue',
          pattern: 'feedback-received',
          payload: {},
        },
      ]),
    ).rejects.toThrow('db down');
  });

  describe('hasAppointmentFeedback', () => {
    it('looks for a rating of that appointment', async () => {
      const { prisma, repository } = buildPrisma();

      await expect(repository.hasAppointmentFeedback(2)).resolves.toBe(false);
      expect(prisma.feedback.findFirst).toHaveBeenCalledWith({
        where: { appointmentId: 2, type: 'appointment_feedback' },
        select: { id: true },
      });
    });

    it('is true once the appointment has one', async () => {
      const { prisma, repository } = buildPrisma();
      prisma.feedback.findFirst.mockResolvedValueOnce({ id: 3 });

      await expect(repository.hasAppointmentFeedback(2)).resolves.toBe(true);
    });
  });
});
