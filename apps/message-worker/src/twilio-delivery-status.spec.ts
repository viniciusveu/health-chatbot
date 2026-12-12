import { DeliveryStatus } from '@app/shared/enums';
import { deliveryStatusFromTwilio } from './twilio-delivery-status';

describe('deliveryStatusFromTwilio', () => {
  it.each([
    ['sent', DeliveryStatus.SENT],
    ['delivered', DeliveryStatus.DELIVERED],
    ['read', DeliveryStatus.READ],
    ['undelivered', DeliveryStatus.UNDELIVERED],
    ['failed', DeliveryStatus.FAILED],
  ])('maps %s', (twilio, status) => {
    expect(deliveryStatusFromTwilio(twilio)).toBe(status);
  });

  it.each([
    'queued',
    'accepted',
    'scheduled',
    'sending',
    'canceled',
    'toString',
    '',
    undefined,
    ['sent'],
  ])('leaves out %p, which says nothing about delivery', (twilio) => {
    expect(deliveryStatusFromTwilio(twilio)).toBeUndefined();
  });
});
