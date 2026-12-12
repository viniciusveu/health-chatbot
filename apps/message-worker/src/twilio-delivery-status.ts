import { DeliveryStatus } from '@app/shared/enums';

/**
 * Twilio's MessageStatus values that report on delivery. The others
 * (queued, accepted, scheduled, sending, canceled) come before a send or
 * instead of one, and are not recorded.
 * See https://www.twilio.com/docs/messaging/api/message-resource#message-status-values
 */
const FROM_TWILIO: Record<string, DeliveryStatus> = {
  sent: DeliveryStatus.SENT,
  delivered: DeliveryStatus.DELIVERED,
  read: DeliveryStatus.READ,
  undelivered: DeliveryStatus.UNDELIVERED,
  failed: DeliveryStatus.FAILED,
};

/** The provider-neutral status for Twilio's, if it reports on delivery */
export function deliveryStatusFromTwilio(
  messageStatus: unknown,
): DeliveryStatus | undefined {
  return typeof messageStatus === 'string' &&
    Object.hasOwn(FROM_TWILIO, messageStatus)
    ? FROM_TWILIO[messageStatus]
    : undefined;
}
