/** A sent message's delivery status, whatever the provider reports it */
export enum DeliveryStatus {
  SENT = 'sent',
  DELIVERED = 'delivered',
  READ = 'read',
  UNDELIVERED = 'undelivered',
  FAILED = 'failed',
}

/**
 * The order statuses come in. Status callbacks can arrive out of order
 * (delivered before sent), so a status never replaces one of higher rank.
 * A message ends delivered, undelivered or failed, and only a delivered
 * one can be read.
 */
export const DELIVERY_STATUS_RANK: Record<DeliveryStatus, number> = {
  [DeliveryStatus.SENT]: 1,
  [DeliveryStatus.DELIVERED]: 2,
  [DeliveryStatus.UNDELIVERED]: 2,
  [DeliveryStatus.FAILED]: 2,
  [DeliveryStatus.READ]: 3,
};
