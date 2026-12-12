import { Logger } from '@nestjs/common';
import { DELIVERY_STATUS_RANK, DeliveryStatus } from '@app/shared/enums';
import { DeliveryStatusService } from './delivery-status.service';

describe('DeliveryStatusService', () => {
  const warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => {});
  const deliveries = { record: jest.fn().mockResolvedValue(true) };
  const service = new DeliveryStatusService(deliveries);

  beforeEach(() => {
    jest.clearAllMocks();
    deliveries.record.mockResolvedValue(true);
  });

  it('ranks a delivery receipt above a failure, and a read above both', () => {
    const rank = DELIVERY_STATUS_RANK;
    expect(rank[DeliveryStatus.SENT]).toBeLessThan(rank[DeliveryStatus.FAILED]);
    expect(rank[DeliveryStatus.FAILED]).toBe(rank[DeliveryStatus.UNDELIVERED]);
    expect(rank[DeliveryStatus.UNDELIVERED]).toBeLessThan(
      rank[DeliveryStatus.DELIVERED],
    );
    expect(rank[DeliveryStatus.DELIVERED]).toBeLessThan(
      rank[DeliveryStatus.READ],
    );
  });

  it.each([
    [DeliveryStatus.SENT, 1],
    [DeliveryStatus.DELIVERED, 3],
    [DeliveryStatus.READ, 4],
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

  it('does not warn again when the failure was already saved or a receipt won', async () => {
    deliveries.record.mockResolvedValue(false);

    await expect(
      service.record('SM1', DeliveryStatus.UNDELIVERED, '63016'),
    ).resolves.toBe(false);

    expect(warn).not.toHaveBeenCalled();
  });
});
