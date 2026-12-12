import { Injectable } from '@nestjs/common';
import { RepositoryFactory } from '@app/database/repository.factory';
import type { FeedbackRepositoryInterface } from '@app/database/repositories/feedback/feedback.repository.interface';
import type { Feedback, OutboxFor } from '@app/database';

@Injectable()
export class FeedbackRepository implements FeedbackRepositoryInterface {
  constructor(private readonly repositoryFactory: RepositoryFactory) {}

  create(data: Feedback, outbox?: OutboxFor): Promise<number> {
    const repo = this.repositoryFactory.getFeedbackRepository();
    return outbox ? repo.create(data, outbox) : repo.create(data);
  }

  hasAppointmentFeedback(appointmentId: number): Promise<boolean> {
    return this.repositoryFactory
      .getFeedbackRepository()
      .hasAppointmentFeedback(appointmentId);
  }
}
