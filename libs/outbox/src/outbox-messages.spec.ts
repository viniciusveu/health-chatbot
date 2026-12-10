import { MessageDataDto } from '@app/shared/dtos';
import {
  ContextOptions,
  InternalContextOptions,
  QueuesEnum,
} from '@app/shared/enums';
import {
  assistantQuestion,
  chatbotEvent,
  feedbackReceived,
  messageReceived,
  sendMessage,
} from './outbox-messages';

describe('outbox messages', () => {
  it.each([
    [
      'an external event',
      chatbotEvent({
        eventId: 1,
        event: ContextOptions.APPOINTMENT_CREATED,
        appointmentId: '2',
      }),
      QueuesEnum.CHATBOT,
      ContextOptions.APPOINTMENT_CREATED,
    ],
    [
      "a patient's message",
      messageReceived({ eventId: 1, From: 'whatsapp:+55', Body: 'oi' }),
      QueuesEnum.CHATBOT,
      InternalContextOptions.MESSAGE_RECEIVED,
    ],
    [
      'a WhatsApp to send',
      sendMessage(new MessageDataDto('Olá', '11999990000', 1)),
      QueuesEnum.MESSAGE_WORKER,
      InternalContextOptions.SEND_MESSAGE,
    ],
    [
      'a question for the assistant',
      assistantQuestion({ eventId: 1, contact: '+55', question: 'jejum?' }),
      QueuesEnum.ASSISTANT,
      InternalContextOptions.ASSISTANT_QUESTION,
    ],
    [
      'a rating for the CRM',
      feedbackReceived({ appointmentId: 2, rating: 5 }),
      QueuesEnum.INTEGRATIONS,
      InternalContextOptions.FEEDBACK_RECEIVED,
    ],
  ])(
    'routes %s to the queue its consumer reads',
    (_, message, queue, pattern) => {
      expect(message).toMatchObject({ queue, pattern });
    },
  );

  it('stores a plain copy of the DTO, as it will be serialized', () => {
    const message = sendMessage(new MessageDataDto('Olá', '11999990000', 1));

    expect(message.payload).toEqual({
      eventId: 1,
      message: 'Olá',
      contact: '+5511999990000',
    });
    expect(Object.getPrototypeOf(message.payload)).toBe(Object.prototype);
  });
});
