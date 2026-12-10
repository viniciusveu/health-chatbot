import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom } from 'rxjs';
import type { AssistantQuestionDto } from '@app/shared/dtos';
import { InternalContextOptions, QueueClientsEnum } from '@app/shared/enums';

/**
 * Hands free-text questions to the Python assistant (apps/assistant) through
 * RabbitMQ. The assistant answers the patient directly by publishing a
 * `send-message` event to the message worker, so nothing comes back here.
 */
@Injectable()
export class AssistantGateway {
  constructor(
    @Inject(QueueClientsEnum.ASSISTANT) private readonly client: ClientProxy,
  ) {}

  async ask(question: AssistantQuestionDto): Promise<void> {
    // emit() is lazy about errors: awaiting it surfaces a failed publish.
    await lastValueFrom(
      this.client.emit(InternalContextOptions.ASSISTANT_QUESTION, question),
      { defaultValue: undefined },
    );
  }
}
