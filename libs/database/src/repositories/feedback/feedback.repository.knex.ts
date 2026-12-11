import { Injectable } from '@nestjs/common';
import type { FeedbackRepositoryInterface } from './feedback.repository.interface';
import { KnexService } from '@app/database/knex.service';
import type { OutboxFor } from '../outbox/outbox.repository.interface';
import { OUTBOX_NEEDS_PRISMA } from '../outbox/outbox.repository.knex';
import { FeedbackType } from '@app/shared/enums/feedback-type.enum';

@Injectable()
export class FeedbackRepositoryKnex implements FeedbackRepositoryInterface {
  constructor(private readonly knexService: KnexService) {}

  async create(data: any, outbox?: OutboxFor): Promise<number> {
    if (outbox) {
      throw new Error(OUTBOX_NEEDS_PRISMA);
    }
    const feedbackCreated = await this.knexService.db('feedback').insert(data);
    return feedbackCreated.id;
  }

  async hasAppointmentFeedback(appointmentId: number): Promise<boolean> {
    const feedback = await this.knexService
      .db('feedback')
      .where({
        appointment_id: appointmentId,
        type: FeedbackType.APPOINTMENT_FEEDBACK,
      })
      .first('id');
    return feedback !== undefined;
  }
}
