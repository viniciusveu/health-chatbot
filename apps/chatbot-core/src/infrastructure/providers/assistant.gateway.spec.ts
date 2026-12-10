import { ClientProxy } from '@nestjs/microservices';
import { of, throwError } from 'rxjs';
import { InternalContextOptions } from '@app/shared/enums';
import type { AssistantQuestionDto } from '@app/shared/dtos';
import { AssistantGateway } from './assistant.gateway';

describe('AssistantGateway', () => {
  const question: AssistantQuestionDto = {
    eventId: 7,
    contact: '+5511999999999',
    question: 'Precisa de jejum?',
  };

  it('publishes the question with the assistant-question pattern', async () => {
    const client = { emit: jest.fn().mockReturnValue(of(undefined)) };
    const gateway = new AssistantGateway(client as unknown as ClientProxy);

    await gateway.ask(question);

    expect(client.emit).toHaveBeenCalledWith(
      InternalContextOptions.ASSISTANT_QUESTION,
      question,
    );
  });

  it('rejects when the broker refuses the message', async () => {
    const client = {
      emit: jest.fn().mockReturnValue(throwError(() => new Error('closed'))),
    };
    const gateway = new AssistantGateway(client as unknown as ClientProxy);

    await expect(gateway.ask(question)).rejects.toThrow('closed');
  });
});
