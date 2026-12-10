import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HubSpotClient } from '@app/hubspot';
import { FeedbackReceivedDto } from '@app/shared/dtos';
import { DEFAULT_APPOINTMENT_ID_PROPERTY } from './hubspot-webhook.service';

const DEFAULT_RATING_PROPERTY = 'patient_rating';

export type FeedbackSyncResult =
  | 'updated'
  | 'no_deal'
  | 'ambiguous'
  | 'invalid'
  | 'disabled';

/**
 * Writes the patient's rating back to the HubSpot deal of the appointment,
 * closing the loop that starts with the deal stage webhook: the team sees
 * the rating on the deal and can act on it with HubSpot workflows (for
 * example, a task for the manager when the rating is 2 or less).
 *
 * The update sets an absolute value, so a redelivered event is harmless.
 * Updating `patient_rating` does not fire the `dealstage` webhook, so there
 * is no loop.
 */
@Injectable()
export class HubSpotFeedbackSyncService {
  private readonly logger = new Logger(HubSpotFeedbackSyncService.name);
  private readonly enabled: boolean;
  private readonly appointmentIdProperty: string;
  private readonly ratingProperty: string;

  constructor(
    private readonly hubSpotClient: HubSpotClient,
    configService: ConfigService,
  ) {
    // HubSpot is optional: without a token, ratings stay in the database only.
    this.enabled = Boolean(
      configService.get<string>('HUBSPOT_ACCESS_TOKEN')?.trim(),
    );
    // `||`, not `??`: an empty KEY= in .env also means "use the default".
    this.appointmentIdProperty =
      configService.get<string>('HUBSPOT_APPOINTMENT_ID_PROPERTY') ||
      DEFAULT_APPOINTMENT_ID_PROPERTY;
    this.ratingProperty =
      configService.get<string>('HUBSPOT_RATING_PROPERTY') ||
      DEFAULT_RATING_PROPERTY;
  }

  async sync(feedback: FeedbackReceivedDto): Promise<FeedbackSyncResult> {
    if (!this.enabled) {
      this.logger.debug('HubSpot is not configured; rating not synced');
      return 'disabled';
    }

    const { appointmentId, rating } = feedback ?? {};
    if (
      !Number.isInteger(appointmentId) ||
      !Number.isInteger(rating) ||
      rating < 0 ||
      rating > 5
    ) {
      this.logger.warn(
        `Ignoring invalid feedback event: ${JSON.stringify(feedback)}`,
      );
      return 'invalid';
    }

    // Two results are enough to tell "exactly one deal" from "ambiguous".
    const dealIds = await this.hubSpotClient.searchDealIds(
      this.appointmentIdProperty,
      String(appointmentId),
      2,
    );

    if (dealIds.length === 0) {
      // The appointment was not created from HubSpot: nothing to update.
      this.logger.log(`No HubSpot deal for appointment ${appointmentId}`);
      return 'no_deal';
    }

    if (dealIds.length > 1) {
      // Writing to the wrong deal is worse than not writing: flag it instead.
      this.logger.warn(
        `Appointment ${appointmentId} matches several HubSpot deals (${dealIds.join(', ')}); rating not synced`,
      );
      return 'ambiguous';
    }

    await this.hubSpotClient.updateDeal(dealIds[0], {
      [this.ratingProperty]: String(rating),
    });
    this.logger.log(
      `Rating of appointment ${appointmentId} written to HubSpot deal ${dealIds[0]}`,
    );
    return 'updated';
  }
}
