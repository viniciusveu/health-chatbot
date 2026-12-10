import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HubSpotClient, type HubSpotRecord } from '@app/hubspot';
import { ContextOptions } from '@app/shared/enums';
import { describeError, isIdString } from '@app/shared/helpers';
import { EventWorkerService } from '../../event-worker.service';
import type {
  HubSpotWebhookEvent,
  HubSpotWebhookResult,
} from './hubspot-webhook-event';

const DEAL_STAGE_CHANGE = 'deal.propertyChange';
const DEAL_STAGE_PROPERTY = 'dealstage';
export const DEFAULT_APPOINTMENT_ID_PROPERTY = 'appointment_id';

/**
 * Parses HUBSPOT_DEAL_STAGE_EVENTS, e.g.
 * "appointmentscheduled:appointment-created,closedwon:collect-feedback",
 * into a map of HubSpot pipeline stage id -> chatbot event.
 */
export function parseStageEvents(
  config: string | undefined,
): Map<string, ContextOptions> {
  const validEvents = new Set<string>(Object.values(ContextOptions));
  const mapping = new Map<string, ContextOptions>();

  for (const entry of (config ?? '').split(',')) {
    if (!entry.trim()) continue;

    const [stage, event] = entry.split(':').map((part) => part?.trim());
    if (!stage || !validEvents.has(event)) {
      throw new Error(`Invalid HUBSPOT_DEAL_STAGE_EVENTS entry: "${entry}"`);
    }
    mapping.set(stage, event as ContextOptions);
  }

  return mapping;
}

/**
 * Turns HubSpot deal stage changes into chatbot events.
 *
 * Each clinic appointment is a deal; moving it to a configured pipeline
 * stage triggers the matching patient message. The deal stores the
 * chatbot's appointment id in a custom property.
 */
@Injectable()
export class HubSpotWebhookService {
  private readonly logger = new Logger(HubSpotWebhookService.name);
  private readonly stageEvents: Map<string, ContextOptions>;
  private readonly appointmentIdProperty: string;

  constructor(
    private readonly hubSpotClient: HubSpotClient,
    private readonly eventWorkerService: EventWorkerService,
    configService: ConfigService,
  ) {
    this.stageEvents = parseStageEvents(
      configService.get<string>('HUBSPOT_DEAL_STAGE_EVENTS'),
    );
    this.appointmentIdProperty =
      configService.get<string>('HUBSPOT_APPOINTMENT_ID_PROPERTY') ||
      DEFAULT_APPOINTMENT_ID_PROPERTY;
  }

  async handle(events: HubSpotWebhookEvent[]): Promise<HubSpotWebhookResult> {
    const result: HubSpotWebhookResult = {
      received: events.length,
      enqueued: 0,
      duplicates: 0,
      ignored: 0,
    };

    const relevant = events.filter((event) => this.isMappedStageChange(event));
    result.ignored += events.length - relevant.length;
    if (relevant.length === 0) {
      return result;
    }

    // One batch read for the whole notification keeps the response well
    // under HubSpot's 5 second timeout.
    const deals = await this.readDeals(relevant);
    let failures = 0;

    for (const event of relevant) {
      const deal = deals.get(String(event.objectId));
      const appointmentId = deal?.properties[this.appointmentIdProperty];

      // Notifications can arrive late and out of order: only act when the
      // deal is still in the stage this notification announces.
      if (
        !deal ||
        deal.properties[DEAL_STAGE_PROPERTY] !== event.propertyValue
      ) {
        this.logger.log(`Skipping stale HubSpot event ${event.eventId}`);
        result.ignored++;
        continue;
      }

      // A missing or malformed id will never succeed, so it is skipped
      // instead of failing the batch and making HubSpot retry for 24 hours.
      // Only the plain form is accepted ("42", not " 42" or "042"): the
      // rating is written back by searching the deal for exactly that text.
      // It must also fit the database column, or the insert would fail the
      // batch on every retry.
      if (!isIdString(appointmentId)) {
        this.logger.warn(
          `Deal ${event.objectId} has no valid "${this.appointmentIdProperty}" (a number without spaces or leading zeros): ${appointmentId}`,
        );
        result.ignored++;
        continue;
      }

      try {
        const { duplicate } = await this.eventWorkerService.emitEvent(
          {
            event: this.stageEvents.get(event.propertyValue),
            appointmentId,
          },
          `hubspot:${event.portalId}:${event.eventId}`,
        );
        if (duplicate) {
          result.duplicates++;
        } else {
          result.enqueued++;
        }
      } catch (error) {
        failures++;
        this.logger.error(
          `HubSpot event ${event.eventId} failed (${describeError(error)})`,
        );
      }
    }

    if (failures > 0) {
      // A non-2xx answer makes HubSpot retry the whole batch later; events
      // already enqueued are recognized by their idempotency key.
      throw new ServiceUnavailableException(
        `${failures} HubSpot event(s) could not be processed`,
      );
    }

    return result;
  }

  private isMappedStageChange(event: HubSpotWebhookEvent): boolean {
    return (
      event.subscriptionType === DEAL_STAGE_CHANGE &&
      event.propertyName === DEAL_STAGE_PROPERTY &&
      this.stageEvents.has(event.propertyValue)
    );
  }

  private async readDeals(
    events: HubSpotWebhookEvent[],
  ): Promise<Map<string, HubSpotRecord>> {
    const ids = [...new Set(events.map((event) => String(event.objectId)))];

    try {
      const deals = await this.hubSpotClient.batchReadDeals(ids, [
        DEAL_STAGE_PROPERTY,
        this.appointmentIdProperty,
      ]);
      return new Map(deals.map((deal) => [deal.id, deal]));
    } catch (error) {
      this.logger.error(
        `Could not read deals from HubSpot (${describeError(error)})`,
      );
      throw new ServiceUnavailableException('HubSpot API unavailable');
    }
  }
}
