import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom } from 'rxjs';
import { FeedbackReceivedDto } from '@app/shared/dtos';
import { InternalContextOptions, QueueClientsEnum } from '@app/shared/enums';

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
      this.client.emit(InternalContextOptions.FEEDBACK_RECEIVED, feedback),
      { defaultValue: undefined },
    );
  }
}
