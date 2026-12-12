import type { Feedback } from '../../generated/prisma/client';
import type { OutboxFor } from '../outbox/outbox.repository.interface';

export interface FeedbackRepositoryInterface {
  /** With `outbox`, its messages are saved in the same transaction. */
  create(data: Feedback, outbox?: OutboxFor): Promise<number>;
  /** Whether the patient already rated this appointment */
  hasAppointmentFeedback(appointmentId: number): Promise<boolean>;
}
