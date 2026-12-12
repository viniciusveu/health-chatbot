import { Inject, Injectable, Logger } from '@nestjs/common';
import type { MessageDeliveryRepositoryInterface } from '@app/database';
import { DELIVERY_STATUS_RANK, DeliveryStatus } from '@app/shared/enums';

/**
 * Records the delivery status of the messages the worker sent, as the
 * provider reports it. Provider-neutral: the provider's route maps its own
 * status values to DeliveryStatus (see deliveryStatusFromTwilio).
 */
@Injectable()
export class DeliveryStatusService {
  private readonly logger = new Logger(DeliveryStatusService.name);

  constructor(
    @Inject('MessageDeliveryRepository')
    private readonly deliveries: MessageDeliveryRepositoryInterface,
  ) {}

  /**
   * Saves the status of message `sid`. Callbacks can arrive out of order,
   * so one older than the status already saved (sent after delivered) is
   * ignored. A message not delivered is logged by its id and error code,
   * which carry no patient data, once: not again for a repeated callback,
   * nor when a delivery receipt arrived first. Tells whether it was saved.
   */
  async record(
    sid: string,
    status: DeliveryStatus,
    errorCode?: string | null,
  ): Promise<boolean> {
    const saved = await this.deliveries.record({
      sid,
      status,
      rank: DELIVERY_STATUS_RANK[status],
      errorCode: errorCode || null,
    });

    if (
      saved &&
      (status === DeliveryStatus.FAILED ||
        status === DeliveryStatus.UNDELIVERED)
    ) {
      this.logger.warn(
        `Message ${sid} was not delivered (${status}${errorCode ? `, error ${errorCode}` : ''})`,
      );
    }
    return saved;
  }
}
