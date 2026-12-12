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
 * (delivered before sent) and more than once, so a status only replaces one
 * of lower rank. A delivery or read receipt comes from the patient's phone,
 * so it outranks a failure reported before it, and a failure never replaces
 * a receipt. Ranks are stored with each row: a change here needs the rows
 * updated too.
 */
export const DELIVERY_STATUS_RANK: Record<DeliveryStatus, number> = {
  [DeliveryStatus.SENT]: 1,
  [DeliveryStatus.UNDELIVERED]: 2,
  [DeliveryStatus.FAILED]: 2,
  [DeliveryStatus.DELIVERED]: 3,
  [DeliveryStatus.READ]: 4,
};
