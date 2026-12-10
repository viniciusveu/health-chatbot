import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom, timeout } from 'rxjs';
import type { FeedbackReceivedDto } from '@app/shared/dtos';
import { InternalContextOptions, QueueClientsEnum } from '@app/shared/enums';

/**
 * How long a publish may take. The thank-you message waits for it, so a
 * broker that never answers must not hold the patient's reply.
 */
export const PUBLISH_TIMEOUT_MS = 5_000;

/**
 * Publishes domain events for external systems. chatbot-core does not know
 * which CRM consumes them: event-worker translates them into HubSpot calls.
 */
@Injectable()
export class IntegrationsGateway {
  constructor(
    @Inject(QueueClientsEnum.INTEGRATIONS) private readonly client: ClientProxy,
  ) {}

  async feedbackReceived(feedback: FeedbackReceivedDto): Promise<void> {
    // emit() reports a failed publish only through the observable.
    await lastValueFrom(
      this.client
        .emit(InternalContextOptions.FEEDBACK_RECEIVED, feedback)
        .pipe(timeout(PUBLISH_TIMEOUT_MS)),
      { defaultValue: undefined },
    );
  }
}
