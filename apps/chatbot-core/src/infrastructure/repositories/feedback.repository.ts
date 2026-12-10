import { Injectable } from '@nestjs/common';
import { RepositoryFactory } from '@app/database/repository.factory';
import type { FeedbackRepositoryInterface } from '@app/database/repositories/feedback/feedback.repository.interface';
import type { Feedback } from '@app/database';

@Injectable()
export class FeedbackRepository implements FeedbackRepositoryInterface {
  constructor(private readonly repositoryFactory: RepositoryFactory) {}

  create(data: Feedback): Promise<number> {
    const repo = this.repositoryFactory.getFeedbackRepository();
    return repo.create(data);
  }
}
