import { Test, TestingModule } from '@nestjs/testing';
import { ChatbotController } from './chatbot.controller';
import { ConfirmAppointmentUseCase } from '../../application/use-cases/confirm-appointment.use-case';
import { AppointmentCreatedUseCase } from '../../application/use-cases/appointment-created.use-case';
import { MessageReceivedUseCase } from '../../application/use-cases/message-received.use-case';
import { EventDataDto, type ReceivedMessageDto } from '@app/shared/dtos';
import { ContextOptions } from '@app/shared/enums';
import { GetAppointmentFeedbackUseCase } from '../../application/use-cases/get-appointment-feedback.use-case';
import { LoggingService } from '@app/logging';
import { Logger } from '@nestjs/common';
import type { RmqContext } from '@nestjs/microservices';

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

/** A delivery's context, with the channel that settles it */
function delivery() {
  const message = {
    fields: { deliveryTag: 1 },
    content: Buffer.from('{}'),
    properties: { headers: {} },
  };
  const channel = {
    ack: jest.fn(),
    nack: jest.fn(),
    assertQueue: jest.fn().mockResolvedValue({}),
    sendToQueue: jest.fn((_q, _c, _o, confirmed) => confirmed(null)),
  };
  const context = {
    getMessage: () => message,
    getChannelRef: () => channel,
  } as unknown as RmqContext;
  return {
    context,
    acked: () =>
      channel.ack.mock.calls.length === 1 && !channel.nack.mock.calls.length,
    deadLettered: () =>
      channel.nack.mock.calls.length === 1 &&
      channel.nack.mock.calls[0][2] === false &&
      !channel.ack.mock.calls.length,
    settled: () =>
      channel.ack.mock.calls.length + channel.nack.mock.calls.length,
    /** Sent to the retry queue, to come back after the lease, then acked */
    retried: () =>
      channel.sendToQueue.mock.calls.map(([queue]) => queue).join() ===
        'chatbot_queue.retry' && channel.ack.mock.calls.length === 1,
  };
}

describe('ChatbotController', () => {
  let chatbotController: ChatbotController;

  let confirmAppointmentUseCase: ConfirmAppointmentUseCase;
  let appointmentCreatedUseCase: AppointmentCreatedUseCase;
  let messageReceivedUseCase: MessageReceivedUseCase;
  let getAppointmentFeedbackUseCase: GetAppointmentFeedbackUseCase;
  const loggingService = {
    claimEvent: jest.fn(),
    claimMessage: jest.fn(),
    holdClaim: jest.fn((_id: number, _token: string, run: () => unknown) =>
      run(),
    ),
  };
  const claimed = { outcome: 'claimed', token: 'token-a' };

  beforeEach(async () => {
    jest.clearAllMocks();
    loggingService.claimEvent.mockResolvedValue(claimed);
    loggingService.claimMessage.mockResolvedValue(claimed);

    const app: TestingModule = await Test.createTestingModule({
      controllers: [ChatbotController],
      providers: [
        {
          provide: ConfirmAppointmentUseCase,
          useValue: {
            execute: jest.fn(),
          },
        },
        {
          provide: AppointmentCreatedUseCase,
          useValue: {
            execute: jest.fn(),
          },
        },
        {
          provide: MessageReceivedUseCase,
          useValue: {
            execute: jest.fn(),
          },
        },
        {
          provide: GetAppointmentFeedbackUseCase,
          useValue: {
            execute: jest.fn(),
          },
        },
        { provide: LoggingService, useValue: loggingService },
      ],
    }).compile();

    chatbotController = app.get<ChatbotController>(ChatbotController);
    confirmAppointmentUseCase = app.get<ConfirmAppointmentUseCase>(
      ConfirmAppointmentUseCase,
    );
    appointmentCreatedUseCase = app.get<AppointmentCreatedUseCase>(
      AppointmentCreatedUseCase,
    );
    messageReceivedUseCase = app.get<MessageReceivedUseCase>(
      MessageReceivedUseCase,
    );
    getAppointmentFeedbackUseCase = app.get<GetAppointmentFeedbackUseCase>(
      GetAppointmentFeedbackUseCase,
    );
  });

  describe('it must be defined', () => {
    it('should be defined', () => {
      expect(chatbotController).toBeDefined();
      expect(confirmAppointmentUseCase).toBeDefined();
      expect(appointmentCreatedUseCase).toBeDefined();
      expect(messageReceivedUseCase).toBeDefined();
      expect(getAppointmentFeedbackUseCase).toBeDefined();
    });
  });

  describe('messageReceived', () => {
    const message: ReceivedMessageDto = {
      eventId: 123,
      From: 'from',
      Body: 'body',
    };

    it('handles a claimed patient message, then acks it', async () => {
      const { context, acked } = delivery();

      await chatbotController.messageReceived(message, context);

      expect(loggingService.claimMessage).toHaveBeenCalledWith(123);
      // The claim is renewed while the use case runs.
      expect(loggingService.holdClaim).toHaveBeenCalledWith(
        123,
        'token-a',
        expect.any(Function),
      );
      expect(messageReceivedUseCase.execute).toHaveBeenCalledWith(message);
      expect(acked()).toBe(true);
    });

    it('acks, without handling it, a copy of a message already handled', async () => {
      loggingService.claimMessage.mockResolvedValue({ outcome: 'done' });
      const { context, acked } = delivery();

      await chatbotController.messageReceived(message, context);

      expect(loggingService.claimEvent).not.toHaveBeenCalled();
      expect(messageReceivedUseCase.execute).not.toHaveBeenCalled();
      expect(acked()).toBe(true);
    });
  });

  describe('appointmentCreated', () => {
    it('should call appointmentCreatedUseCase.execute with the correct message', async () => {
      const message: EventDataDto = {
        eventId: 7,
        event: ContextOptions.APPOINTMENT_CREATED,
        appointmentId: 'some id',
      };
      const { context, acked } = delivery();

      await chatbotController.appointmentCreated(message, context);

      expect(loggingService.claimEvent).toHaveBeenCalledWith(7);
      expect(appointmentCreatedUseCase.execute).toHaveBeenCalledWith(message);
      expect(acked()).toBe(true);
    });
  });

  describe('events delivered more than once', () => {
    const message: EventDataDto = {
      eventId: 7,
      event: ContextOptions.APPOINTMENT_CREATED,
      appointmentId: '1',
    };

    it('acks, without handling them, copies of events already handled', async () => {
      loggingService.claimEvent.mockResolvedValue({ outcome: 'done' });
      const deliveries = [delivery(), delivery(), delivery()];

      await chatbotController.appointmentCreated(
        message,
        deliveries[0].context,
      );
      await chatbotController.confirmAppointment(
        message,
        deliveries[1].context,
      );
      await chatbotController.getAppointmentFeedback(
        message,
        deliveries[2].context,
      );

      expect(loggingService.claimEvent).toHaveBeenCalledTimes(3);
      expect(appointmentCreatedUseCase.execute).not.toHaveBeenCalled();
      expect(confirmAppointmentUseCase.execute).not.toHaveBeenCalled();
      expect(getAppointmentFeedbackUseCase.execute).not.toHaveBeenCalled();
      expect(deliveries.every(({ acked }) => acked())).toBe(true);
    });

    it('sends a copy back to the queue later while another consumer holds the claim', async () => {
      // Say the consumer that claimed it died: by the time the copy comes
      // back, the lease has run out and the copy takes the event over.
      loggingService.claimEvent.mockResolvedValue({ outcome: 'held' });
      const { context, retried } = delivery();

      await chatbotController.confirmAppointment(message, context);

      expect(confirmAppointmentUseCase.execute).not.toHaveBeenCalled();
      expect(retried()).toBe(true);
    });

    it('dead-letters an event whose log row does not exist', async () => {
      loggingService.claimEvent.mockResolvedValue({ outcome: 'missing' });
      const { context, deadLettered } = delivery();

      await chatbotController.appointmentCreated(message, context);

      expect(appointmentCreatedUseCase.execute).not.toHaveBeenCalled();
      expect(deadLettered()).toBe(true);
    });

    it('dead-letters an event without a valid eventId, without touching the log', async () => {
      const deliveries = [delivery(), delivery()];

      await chatbotController.appointmentCreated(
        { ...message, eventId: undefined },
        deliveries[0].context,
      );
      await chatbotController.appointmentCreated(
        { ...message, eventId: '7' as unknown as number },
        deliveries[1].context,
      );

      expect(loggingService.claimEvent).not.toHaveBeenCalled();
      expect(appointmentCreatedUseCase.execute).not.toHaveBeenCalled();
      expect(deliveries.every(({ deadLettered }) => deadLettered())).toBe(true);
    });

    it('leaves a delivery whose handling failed to Nest, which dead-letters it', async () => {
      // nackOnInternalError: settling it here too would close the channel.
      appointmentCreatedUseCase.execute = jest
        .fn()
        .mockRejectedValue(new Error('db down'));
      const { context, settled } = delivery();

      await expect(
        chatbotController.appointmentCreated(message, context),
      ).rejects.toThrow('db down');
      expect(settled()).toBe(0);
    });
  });

  describe('confirmAppointment', () => {
    it('should call confirmAppointmentUseCase.execute with the correct message', async () => {
      const message: EventDataDto = {
        eventId: 8,
        event: ContextOptions.CONFIRM_APPOINTMENT,
        appointmentId: 'some id',
      };
      await chatbotController.confirmAppointment(message, delivery().context);
      expect(loggingService.claimEvent).toHaveBeenCalledWith(8);
      expect(confirmAppointmentUseCase.execute).toHaveBeenCalledWith(message);
    });
  });

  describe('getAppointmentFeedback', () => {
    it('should call getAppointmentFeedbackUseCase.execute with the correct message', async () => {
      const message: EventDataDto = {
        eventId: 9,
        event: ContextOptions.COLLECT_FEEDBACK,
        appointmentId: 'some id',
      };
      await chatbotController.getAppointmentFeedback(
        message,
        delivery().context,
      );
      expect(loggingService.claimEvent).toHaveBeenCalledWith(9);
      expect(getAppointmentFeedbackUseCase.execute).toHaveBeenCalledWith(
        message,
      );
    });
  });
});
