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

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

describe('ChatbotController', () => {
  let chatbotController: ChatbotController;

  let confirmAppointmentUseCase: ConfirmAppointmentUseCase;
  let appointmentCreatedUseCase: AppointmentCreatedUseCase;
  let messageReceivedUseCase: MessageReceivedUseCase;
  let getAppointmentFeedbackUseCase: GetAppointmentFeedbackUseCase;
  const loggingService = { claimEvent: jest.fn(), claimMessage: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    loggingService.claimEvent.mockResolvedValue(true);
    loggingService.claimMessage.mockResolvedValue(true);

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
    it('should call messageReceivedUseCase.execute with the correct message', async () => {
      const message: ReceivedMessageDto = {
        eventId: 123,
        From: 'from',
        Body: 'body',
      };
      await chatbotController.messageReceived(message);
      expect(loggingService.claimMessage).toHaveBeenCalledWith(123);
      expect(messageReceivedUseCase.execute).toHaveBeenCalledWith(message);
    });

    it('skips a patient message another delivery already claimed', async () => {
      loggingService.claimMessage.mockResolvedValue(false);

      await chatbotController.messageReceived({
        eventId: 123,
        From: 'from',
        Body: 'body',
      });

      expect(loggingService.claimEvent).not.toHaveBeenCalled();
      expect(messageReceivedUseCase.execute).not.toHaveBeenCalled();
    });
  });

  describe('appointmentCreated', () => {
    it('should call appointmentCreatedUseCase.execute with the correct message', async () => {
      const message: EventDataDto = {
        eventId: 7,
        event: ContextOptions.APPOINTMENT_CREATED,
        appointmentId: 'some id',
      };
      await chatbotController.appointmentCreated(message);
      expect(loggingService.claimEvent).toHaveBeenCalledWith(7);
      expect(appointmentCreatedUseCase.execute).toHaveBeenCalledWith(message);
    });
  });

  describe('events delivered more than once', () => {
    const message: EventDataDto = {
      eventId: 7,
      event: ContextOptions.APPOINTMENT_CREATED,
      appointmentId: '1',
    };

    it('skips an event another delivery already claimed', async () => {
      loggingService.claimEvent.mockResolvedValue(false);

      await chatbotController.appointmentCreated(message);
      await chatbotController.confirmAppointment(message);
      await chatbotController.getAppointmentFeedback(message);

      expect(loggingService.claimEvent).toHaveBeenCalledTimes(3);
      expect(appointmentCreatedUseCase.execute).not.toHaveBeenCalled();
      expect(confirmAppointmentUseCase.execute).not.toHaveBeenCalled();
      expect(getAppointmentFeedbackUseCase.execute).not.toHaveBeenCalled();
    });

    it('skips an event without a valid eventId, without touching the log', async () => {
      await chatbotController.appointmentCreated({
        ...message,
        eventId: undefined,
      });
      await chatbotController.appointmentCreated({
        ...message,
        eventId: '7' as unknown as number,
      });

      expect(loggingService.claimEvent).not.toHaveBeenCalled();
      expect(appointmentCreatedUseCase.execute).not.toHaveBeenCalled();
    });
  });

  describe('confirmAppointment', () => {
    it('should call confirmAppointmentUseCase.execute with the correct message', async () => {
      const message: EventDataDto = {
        eventId: 8,
        event: ContextOptions.CONFIRM_APPOINTMENT,
        appointmentId: 'some id',
      };
      await chatbotController.confirmAppointment(message);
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
      await chatbotController.getAppointmentFeedback(message);
      expect(loggingService.claimEvent).toHaveBeenCalledWith(9);
      expect(getAppointmentFeedbackUseCase.execute).toHaveBeenCalledWith(
        message,
      );
    });
  });
});
