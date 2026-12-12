import { Logger } from '@nestjs/common';
import { DeliveryStatus } from '@app/shared/enums';
import { DeliveryStatusService } from './delivery-status.service';

describe('DeliveryStatusService', () => {
  const warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => {});
  const deliveries = { record: jest.fn().mockResolvedValue(true) };
  const service = new DeliveryStatusService(deliveries);

  beforeEach(() => jest.clearAllMocks());

  it.each([
    [DeliveryStatus.SENT, 1],
    [DeliveryStatus.DELIVERED, 2],
    [DeliveryStatus.READ, 3],
  ])('saves %s with rank %i', async (status, rank) => {
    await service.record('SM1', status);

    expect(deliveries.record).toHaveBeenCalledWith({
      sid: 'SM1',
      status,
      rank,
      errorCode: null,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([DeliveryStatus.UNDELIVERED, DeliveryStatus.FAILED])(
    'saves %s with its error code and warns by message id only',
    async (status) => {
      await service.record('SM1', status, '63016');

      expect(deliveries.record).toHaveBeenCalledWith({
        sid: 'SM1',
        status,
        rank: 2,
        errorCode: '63016',
      });
      expect(warn).toHaveBeenCalledWith(
        `Message SM1 was not delivered (${status}, error 63016)`,
      );
    },
  );
});
