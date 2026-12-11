import { Controller, Logger, UseInterceptors } from '@nestjs/common';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import type { FeedbackReceivedDto } from '@app/shared/dtos';
import { InternalContextOptions } from '@app/shared/enums';
import { describeError } from '@app/shared/helpers';
import { ack } from '@app/rabbitmq';
import { HubSpotFeedbackSyncService } from './hubspot-feedback-sync.service';
import { MessageTracingInterceptor } from '@app/telemetry';

// A span for each RabbitMQ message it handles
@UseInterceptors(MessageTracingInterceptor)
@Controller()
export class HubSpotFeedbackController {
  private readonly logger = new Logger(HubSpotFeedbackController.name);

  constructor(private readonly syncService: HubSpotFeedbackSyncService) {}

  @EventPattern(InternalContextOptions.FEEDBACK_RECEIVED)
  async feedbackReceived(
    @Payload() feedback: FeedbackReceivedDto,
    @Ctx() context: RmqContext,
  ): Promise<void> {
    try {
      await this.syncService.sync(feedback);
    } catch (error) {
      // The rating is already saved in our database, which stays the source
      // of truth; the HubSpot client has retried transient failures.
      this.logger.error(
        `Could not sync the rating of appointment ${feedback?.appointmentId} to HubSpot (${describeError(error)})`,
      );
    } finally {
      // The queue is consumed with manual acks (see main.ts). Acknowledging
      // only now lets the next event in once this one is finished.
      ack(context);
    }
  }
}
