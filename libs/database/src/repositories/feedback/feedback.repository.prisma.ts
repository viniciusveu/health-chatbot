import { PrismaService } from '@app/database/prisma.service';
import type { FeedbackRepositoryInterface } from './feedback.repository.interface';
import type { OutboxFor } from '../outbox/outbox.repository.interface';
import { saveOutbox } from '../outbox/outbox.repository.prisma';
import type { Feedback } from '../../generated/prisma/client';
import { FeedbackType } from '@app/shared/enums/feedback-type.enum';

export class FeedbackRepositoryPrisma implements FeedbackRepositoryInterface {
  constructor(private readonly prisma: PrismaService) {}

  async create(data: Feedback, outbox?: OutboxFor): Promise<number> {
    if (!outbox) {
      const feedbackCreated = await this.prisma.feedback.create({ data });
      return feedbackCreated.id;
    }

    // The rating and its messages are saved together or not at all.
    return this.prisma.$transaction(async (tx) => {
      const feedbackCreated = await tx.feedback.create({ data });
      await saveOutbox(tx, outbox(feedbackCreated.id));
      return feedbackCreated.id;
    });
  }

  async hasAppointmentFeedback(appointmentId: number): Promise<boolean> {
    const feedback = await this.prisma.feedback.findFirst({
      where: { appointmentId, type: FeedbackType.APPOINTMENT_FEEDBACK },
      select: { id: true },
    });
    return feedback !== null;
  }
}
