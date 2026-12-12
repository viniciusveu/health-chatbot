import type { MessageDeliveryRepositoryInterface } from './message-delivery.repository.interface';

/** Delivery status needs DB_TYPE=prisma, as the outbox does. */
export const DELIVERY_NEEDS_PRISMA =
  'Delivery status is implemented for DB_TYPE=prisma only.';

export class MessageDeliveryRepositoryKnex implements MessageDeliveryRepositoryInterface {
  record(): Promise<boolean> {
    return Promise.reject(new Error(DELIVERY_NEEDS_PRISMA));
  }
}
