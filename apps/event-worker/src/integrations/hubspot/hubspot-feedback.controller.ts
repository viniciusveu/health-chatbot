import { Controller, Logger } from '@nestjs/common';
import { EventPattern, Payload } from '@nestjs/microservices';
import { FeedbackReceivedDto } from '@app/shared/dtos';
import { InternalContextOptions } from '@app/shared/enums';
import { HubSpotFeedbackSyncService } from './hubspot-feedback-sync.service';

@Controller()
export class HubSpotFeedbackController {
  private readonly logger = new Logger(HubSpotFeedbackController.name);

  constructor(private readonly syncService: HubSpotFeedbackSyncService) {}

  @EventPattern(InternalContextOptions.FEEDBACK_RECEIVED)
  async feedbackReceived(
    @Payload() feedback: FeedbackReceivedDto,
  ): Promise<void> {
    try {
      await this.syncService.sync(feedback);
    } catch (error) {
      // The rating is already saved in our database, which stays the source
      // of truth; the HubSpot client has retried transient failures.
      this.logger.error(
        `Could not sync the rating of appointment ${feedback?.appointmentId} to HubSpot: ${error}`,
      );
    }
  }
}
