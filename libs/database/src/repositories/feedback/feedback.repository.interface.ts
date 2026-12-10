import type { Feedback } from '../../generated/prisma/client';

export interface FeedbackRepositoryInterface {
  create(data: Feedback): Promise<number>;
}
