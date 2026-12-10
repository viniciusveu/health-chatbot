import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  CONFIRMATION_FOLLOW_UP,
  looksLikeRating,
  MessageReceivedUseCase,
  parseConfirmation,
} from './message-received.use-case';
import { AppointmentRepository } from '../../infrastructure/repositories/appointment.repository';
import { FeedbackRepository } from '../../infrastructure/repositories/feedback.repository';
import { LoggingService } from '@app/logging';
import { OutboxRelay } from '@app/outbox';
import { LogDto, type ReceivedMessageDto } from '@app/shared/dtos';
import {
  ContextOptions,
  InternalContextOptions,
  QueuesEnum,
} from '@app/shared/enums';
import { FeedbackType } from '@app/shared/enums/feedback-type.enum';
import type { Feedback, OutboxFor, OutboxMessageInput } from '@app/database';

// Mock dependencies
const mockAppointmentRepository = {
  getAppointmentById: jest.fn(),
  confirmAppointmentById: jest.fn(),
  cancelAppointmentById: jest.fn(),
};

const mockFeedbackRepository = {
  create: jest.fn(),
};

const mockLoggingService = {
  getLastLogByContactInfo: jest.fn(),
  messageProcessed: jest.fn(),
};

const mockOutboxRelay = {
  nudge: jest.fn(),
};

/** The messages execute() saved in the outbox along with its outcome */
const published = (): OutboxMessageInput[] =>
  mockLoggingService.messageProcessed.mock.calls.flatMap(
    ([data, outbox]: [{ id: number }, OutboxFor | undefined]) =>
      outbox ? outbox(data.id) : [],
  );
const payloadsOf = (pattern: InternalContextOptions) =>
  published()
    .filter((message) => message.pattern === pattern)
    .map(({ payload }) => payload);
/** WhatsApp messages to send */
const sent = () => payloadsOf(InternalContextOptions.SEND_MESSAGE);
/** Questions for the assistant */
const asked = () => payloadsOf(InternalContextOptions.ASSISTANT_QUESTION);
/** Ratings for the CRM, saved in the outbox along with the Feedback row */
const ratings = () =>
  mockFeedbackRepository.create.mock.calls
    .flatMap(([, outbox]: [unknown, OutboxFor | undefined]) =>
      outbox ? outbox(1) : [],
    )
    .filter(
      (message) => message.pattern === InternalContextOptions.FEEDBACK_RECEIVED,
    )
    .map(({ payload }) => payload);
/** Failures recorded on the patient's message */
const errors = () =>
  mockLoggingService.messageProcessed.mock.calls
    .map(([data]: [{ msgError?: string }]) => data)
    .filter((data) => data.msgError);

describe('MessageReceivedUseCase', () => {
  let useCase: MessageReceivedUseCase;
  let appointmentRepository: AppointmentRepository;
  let feedbackRepository: FeedbackRepository;
  let loggingService: LoggingService;

  const contactNumber = '1234567890';
  const receivedMessageData: ReceivedMessageDto = {
    From: `whatsapp:+55${contactNumber}`, // Example format
    Body: '', // Will be set per test
    eventId: 12345,
    // Add other required fields from ReceivedMessageDto if any
  };

  const baseLastLog = {
    id: 987,
    appointmentId: 123,
    contactInfo: contactNumber,
    contextType: ContextOptions.APPOINTMENT_CREATED, // Default, will be overridden
    msgContent: 'Previous message sent',
    receivedAt: new Date(),
    // Add other required fields from LogDto if any
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessageReceivedUseCase,
        {
          provide: AppointmentRepository,
          useValue: mockAppointmentRepository,
        },
        {
          provide: FeedbackRepository,
          useValue: mockFeedbackRepository,
        },
        {
          provide: LoggingService,
          useValue: mockLoggingService,
        },
        {
          provide: OutboxRelay,
          useValue: mockOutboxRelay,
        },
      ],
    }).compile();

    useCase = module.get<MessageReceivedUseCase>(MessageReceivedUseCase);
    appointmentRepository = module.get<AppointmentRepository>(
      AppointmentRepository,
    );
    feedbackRepository = module.get<FeedbackRepository>(FeedbackRepository);
    loggingService = module.get<LoggingService>(LoggingService);
  });

  afterEach(() => jest.restoreAllMocks());

  it('should be defined', () => {
    expect(useCase).toBeDefined();
  });

  // ==========================================================================
  // Test Scenarios for execute()
  // ==========================================================================
  describe('execute', () => {
    // --- Collect Feedback Context ---
    describe('when last context is COLLECT_FEEDBACK', () => {
      const lastLogFeedback = {
        ...baseLastLog,
        contextType: ContextOptions.COLLECT_FEEDBACK,
      };

      it('should process valid feedback (rating 4), create feedback, log, and emit thank you message', async () => {
        // Arrange
        const rating = '4';
        const messageData = { ...receivedMessageData, Body: rating };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
          lastLogFeedback,
        );
        mockFeedbackRepository.create.mockResolvedValueOnce({} as Feedback); // Simulate successful creation
        mockLoggingService.messageProcessed.mockResolvedValueOnce(undefined);

        // Act
        await useCase.execute(messageData);

        // Assert
        expect(loggingService.getLastLogByContactInfo).toHaveBeenCalledWith(
          contactNumber,
        );
        expect(feedbackRepository.create).toHaveBeenCalledTimes(1);
        expect(feedbackRepository.create).toHaveBeenCalledWith(
          {
            appointmentId: lastLogFeedback.appointmentId,
            type: FeedbackType.APPOINTMENT_FEEDBACK,
            rating: parseInt(rating),
          },
          expect.any(Function),
        );
        expect(loggingService.messageProcessed).toHaveBeenCalledTimes(1);
        expect(loggingService.messageProcessed).toHaveBeenCalledWith(
          {
            id: messageData.eventId,
            contextType: ContextOptions.COLLECT_FEEDBACK,
            appointmentId: lastLogFeedback.appointmentId,
          },
          expect.any(Function),
        );
        expect(sent()).toHaveLength(1);
        expect(sent()).toContainEqual(
          expect.objectContaining({
            message: 'Obrigado pela avaliação.',
            contact: '+55' + contactNumber,
          }),
        );
        expect(errors()).toEqual([]);
        // The rating goes to the CRM in the same transaction as the
        // Feedback row, and the reply with the outcome of the message.
        expect(ratings()).toEqual([
          { appointmentId: lastLogFeedback.appointmentId, rating: 4 },
        ]);
        expect(published().map(({ queue }) => queue)).toEqual([
          QueuesEnum.MESSAGE_WORKER,
        ]);
        expect(mockOutboxRelay.nudge).toHaveBeenCalledTimes(1);
      });

      it('keeps the rating for the CRM when saving the outcome fails', async () => {
        jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
        const error = new Error('db down');
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
          lastLogFeedback,
        );
        mockFeedbackRepository.create.mockResolvedValueOnce(1);
        mockLoggingService.messageProcessed.mockRejectedValueOnce(error);

        await useCase.execute({ ...receivedMessageData, Body: '5' });

        expect(ratings()).toEqual([
          { appointmentId: lastLogFeedback.appointmentId, rating: 5 },
        ]);
        expect(errors()).toEqual([
          { id: receivedMessageData.eventId, msgError: `${error}` },
        ]);
      });

      it('should handle an out-of-range rating ("7"), log, and emit validation error message', async () => {
        // Arrange
        const invalidRating = '7';
        const messageData = { ...receivedMessageData, Body: invalidRating };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
          lastLogFeedback,
        );
        mockLoggingService.messageProcessed.mockResolvedValueOnce(undefined);

        // Act
        await useCase.execute(messageData);

        // Assert
        expect(loggingService.getLastLogByContactInfo).toHaveBeenCalledWith(
          contactNumber,
        );
        expect(feedbackRepository.create).not.toHaveBeenCalled(); // Should not create feedback
        expect(ratings()).toEqual([]);
        expect(loggingService.messageProcessed).toHaveBeenCalledTimes(1);
        expect(sent()).toHaveLength(1);
        expect(sent()).toContainEqual(
          expect.objectContaining({
            message:
              'Sua nota deve ser entre 0 e 5. Por favor, envie um valor válido.',
            contact: '+55' + contactNumber,
          }),
        );
        expect(errors()).toEqual([]);
      });
    });

    // --- Confirm Appointment Context ---
    describe('when last context is CONFIRM_APPOINTMENT', () => {
      const lastLogConfirm = {
        ...baseLastLog,
        contextType: ContextOptions.CONFIRM_APPOINTMENT,
      };

      it('should process positive confirmation ("Sim"), confirm appointment, log, and emit confirmation message', async () => {
        // Arrange
        const confirmation = 'Sim';
        const messageData = { ...receivedMessageData, Body: confirmation };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
          lastLogConfirm as LogDto,
        );
        mockAppointmentRepository.confirmAppointmentById.mockResolvedValueOnce(
          undefined,
        );
        mockLoggingService.messageProcessed.mockResolvedValueOnce(undefined);

        // Act
        await useCase.execute(messageData);

        // Assert
        expect(loggingService.getLastLogByContactInfo).toHaveBeenCalledWith(
          contactNumber,
        );
        expect(
          appointmentRepository.confirmAppointmentById,
        ).toHaveBeenCalledTimes(1);
        expect(
          appointmentRepository.confirmAppointmentById,
        ).toHaveBeenCalledWith(lastLogConfirm.appointmentId);
        expect(
          appointmentRepository.cancelAppointmentById,
        ).not.toHaveBeenCalled();
        expect(loggingService.messageProcessed).toHaveBeenCalledTimes(1);
        expect(sent()).toHaveLength(1);
        expect(sent()).toContainEqual(
          expect.objectContaining({
            message: 'Seu agendamento foi confirmado. Obrigado!',
            contact: '+55' + contactNumber,
          }),
        );
        expect(errors()).toEqual([]);
      });

      it('should process negative confirmation ("não"), cancel appointment, log, and emit cancellation message', async () => {
        // Arrange
        const cancellation = 'não';
        const messageData = { ...receivedMessageData, Body: cancellation };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
          lastLogConfirm as LogDto,
        );
        mockAppointmentRepository.cancelAppointmentById.mockResolvedValueOnce(
          undefined,
        );
        mockLoggingService.messageProcessed.mockResolvedValueOnce(undefined);

        // Act
        await useCase.execute(messageData);

        // Assert
        expect(loggingService.getLastLogByContactInfo).toHaveBeenCalledWith(
          contactNumber,
        );
        expect(
          appointmentRepository.cancelAppointmentById,
        ).toHaveBeenCalledTimes(1);
        expect(
          appointmentRepository.cancelAppointmentById,
        ).toHaveBeenCalledWith(lastLogConfirm.appointmentId);
        expect(
          appointmentRepository.confirmAppointmentById,
        ).not.toHaveBeenCalled();
        expect(loggingService.messageProcessed).toHaveBeenCalledTimes(1);
        expect(sent()).toHaveLength(1);
        expect(sent()).toContainEqual(
          expect.objectContaining({
            message:
              'Seu agendamento foi cancelado. Obrigado! \nCaso tenha cancelado por engano, entre em contato no 0500.',
            contact: '+55' + contactNumber,
          }),
        );
        expect(errors()).toEqual([]);
      });

      it('should hand an unclear answer ("talvez") to the assistant with the reminder', async () => {
        const messageData = { ...receivedMessageData, Body: 'talvez' };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
          lastLogConfirm,
        );
        mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce({
          id: 123,
          status: 'PENDING',
        });

        await useCase.execute(messageData);

        expect(
          appointmentRepository.confirmAppointmentById,
        ).not.toHaveBeenCalled();
        expect(
          appointmentRepository.cancelAppointmentById,
        ).not.toHaveBeenCalled();
        expect(sent()).toEqual([]);
        expect(asked()).toContainEqual({
          eventId: messageData.eventId,
          contact: '+55' + contactNumber,
          question: 'talvez',
          followUp: CONFIRMATION_FOLLOW_UP,
        });
      });

      it.each(['Sim, estarei lá!', 'sim obrigada', 'Confirmo'])(
        'confirms a polite confirmation (%p)',
        async (body) => {
          mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
            lastLogConfirm,
          );

          await useCase.execute({ ...receivedMessageData, Body: body });

          expect(
            appointmentRepository.confirmAppointmentById,
          ).toHaveBeenCalledWith(123);
          expect(asked()).toEqual([]);
        },
      );

      it.each([
        'Não vou conseguir ir',
        'sim, estou com dor no peito',
        'socorro',
      ])('never cancels or confirms on %p', async (body) => {
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
          lastLogConfirm,
        );
        mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce({
          id: 123,
          status: 'PENDING',
        });

        await useCase.execute({ ...receivedMessageData, Body: body });

        expect(
          appointmentRepository.confirmAppointmentById,
        ).not.toHaveBeenCalled();
        expect(
          appointmentRepository.cancelAppointmentById,
        ).not.toHaveBeenCalled();
        expect(asked()).toContainEqual(
          expect.objectContaining({
            question: body,
            followUp: CONFIRMATION_FOLLOW_UP,
          }),
        );
      });
    });

    // --- Error Handling ---
    it('should log error if getLastLogByContactInfo fails', async () => {
      // Arrange
      const errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const error = new Error('DB Log Error');
      mockLoggingService.getLastLogByContactInfo.mockRejectedValueOnce(error);

      // Act
      await useCase.execute(receivedMessageData);

      // Assert
      expect(loggingService.getLastLogByContactInfo).toHaveBeenCalledWith(
        contactNumber,
      );
      // The class and stack frames: the message can quote the patient's text.
      expect(errorLog).toHaveBeenCalledWith(
        `Event ${receivedMessageData.eventId} failed (Error)`,
        expect.stringContaining('at '),
      );
      expect(errorLog.mock.calls.flat().join('\n')).not.toContain(
        error.message,
      );
      // A message status, not an event one: the row is a patient's message.
      expect(loggingService.messageProcessed).toHaveBeenCalledTimes(1);
      expect(loggingService.messageProcessed).toHaveBeenCalledWith({
        id: receivedMessageData.eventId,
        msgError: `${error}`,
      });
      expect(feedbackRepository.create).not.toHaveBeenCalled();
      expect(
        appointmentRepository.confirmAppointmentById,
      ).not.toHaveBeenCalled();
      expect(
        appointmentRepository.cancelAppointmentById,
      ).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
    });

    // --- Free text goes to the AI assistant ---
    describe('when the message is not a reply to a pending question', () => {
      const expectHandedToAssistant = (
        messageData: ReceivedMessageDto,
        followUp: string | undefined,
        appointmentId: number | undefined,
      ) => {
        expect(loggingService.messageProcessed).toHaveBeenCalledWith(
          {
            id: messageData.eventId,
            contextType: ContextOptions.FAQ,
            appointmentId,
          },
          expect.any(Function),
        );
        expect(asked()).toHaveLength(1);
        expect(asked()).toContainEqual({
          eventId: messageData.eventId,
          contact: '+55' + contactNumber,
          question: messageData.Body,
          followUp,
        });
        expect(sent()).toEqual([]);
        expect(errors()).toEqual([]);
      };

      it('hands the question to the assistant when the contact has no history', async () => {
        const messageData = {
          ...receivedMessageData,
          Body: 'Precisa de jejum para exame de sangue?',
        };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
          undefined,
        );

        await useCase.execute(messageData);

        expectHandedToAssistant(messageData, undefined, undefined);
      });

      it('hands the question to the assistant after an appointment notification', async () => {
        const messageData = { ...receivedMessageData, Body: 'Onde fica?' };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
          baseLastLog,
        );

        await useCase.execute(messageData);

        expectHandedToAssistant(messageData, undefined, 123);
      });

      it('hands the question to the assistant for an unknown context', async () => {
        const messageData = { ...receivedMessageData, Body: 'Oi, tudo bem?' };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce({
          ...baseLastLog,
          contextType: 'INVALID_CONTEXT' as any,
        } as LogDto);

        await useCase.execute(messageData);

        expectHandedToAssistant(messageData, undefined, 123);
      });

      it('reminds the patient to confirm when a question arrives during a pending confirmation', async () => {
        const messageData = {
          ...receivedMessageData,
          Body: 'Posso levar acompanhante?',
        };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce({
          ...baseLastLog,
          contextType: ContextOptions.CONFIRM_APPOINTMENT,
        });
        mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce({
          id: 123,
          status: 'PENDING',
        });

        await useCase.execute(messageData);

        expect(appointmentRepository.getAppointmentById).toHaveBeenCalledWith(
          '123',
        );
        expect(
          appointmentRepository.confirmAppointmentById,
        ).not.toHaveBeenCalled();
        expect(
          appointmentRepository.cancelAppointmentById,
        ).not.toHaveBeenCalled();
        expectHandedToAssistant(messageData, CONFIRMATION_FOLLOW_UP, 123);
      });

      it('does not remind the patient once the appointment is confirmed', async () => {
        const messageData = {
          ...receivedMessageData,
          Body: 'Posso levar acompanhante?',
        };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce({
          ...baseLastLog,
          contextType: ContextOptions.CONFIRM_APPOINTMENT,
        });
        mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce({
          id: 123,
          status: 'CONFIRMED',
        });

        await useCase.execute(messageData);

        expectHandedToAssistant(messageData, undefined, 123);
      });

      it('still answers when the appointment lookup for the reminder fails', async () => {
        const messageData = {
          ...receivedMessageData,
          Body: 'Posso levar acompanhante?',
        };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce({
          ...baseLastLog,
          contextType: ContextOptions.CONFIRM_APPOINTMENT,
        });
        const warnLog = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => {});
        mockAppointmentRepository.getAppointmentById.mockRejectedValueOnce(
          new Error('db down'),
        );

        await useCase.execute(messageData);

        expectHandedToAssistant(messageData, undefined, 123);
        expect(warnLog).toHaveBeenCalledWith(
          'Could not check appointment 123 (Error)',
        );
      });

      it('hands a question to the assistant instead of treating it as a rating', async () => {
        const messageData = {
          ...receivedMessageData,
          Body: 'Como vejo o resultado do exame?',
        };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce({
          ...baseLastLog,
          contextType: ContextOptions.COLLECT_FEEDBACK,
        });

        await useCase.execute(messageData);

        expect(feedbackRepository.create).not.toHaveBeenCalled();
        expectHandedToAssistant(messageData, undefined, 123);
      });

      it('hands a short message to the assistant while a rating is pending', async () => {
        const messageData = { ...receivedMessageData, Body: 'desmaiei' };
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce({
          ...baseLastLog,
          contextType: ContextOptions.COLLECT_FEEDBACK,
        });

        await useCase.execute(messageData);

        expect(feedbackRepository.create).not.toHaveBeenCalled();
        expectHandedToAssistant(messageData, undefined, 123);
      });

      it('records the error when saving the outcome fails, publishing nothing', async () => {
        const errorLog = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});
        const error = new Error('db down');
        mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce(
          undefined,
        );
        mockLoggingService.messageProcessed.mockRejectedValueOnce(error);

        await useCase.execute({ ...receivedMessageData, Body: 'Oi?' });

        expect(errorLog).toHaveBeenCalled();
        expect(loggingService.messageProcessed).toHaveBeenLastCalledWith({
          id: receivedMessageData.eventId,
          msgError: `${error}`,
        });
        expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
      });
    });

    it('accepts a confirmation surrounded by spaces', async () => {
      mockLoggingService.getLastLogByContactInfo.mockResolvedValueOnce({
        ...baseLastLog,
        contextType: ContextOptions.CONFIRM_APPOINTMENT,
      });

      await useCase.execute({ ...receivedMessageData, Body: '  Sim ' });

      expect(appointmentRepository.confirmAppointmentById).toHaveBeenCalledWith(
        123,
      );
      expect(asked()).toEqual([]);
    });

    // Add more specific error tests for repository failures, queue emit failures etc. if needed,
    // following the pattern in the other spec files.
  });
});

describe('parseConfirmation', () => {
  it.each([
    ['sim', 'confirm'],
    ['  Sim ', 'confirm'],
    ['SIM!!', 'confirm'],
    ['s', 'confirm'],
    ['Sim, com certeza. Obrigado!', 'confirm'],
    ['não', 'cancel'],
    ['Nao.', 'cancel'],
    ['N', 'cancel'],
    ['não, obrigado', undefined],
    ['não posso ir', undefined],
    ['sim, mas preciso remarcar', undefined],
    ['sim?', undefined],
    ['talvez', undefined],
    ['', undefined],
  ])('%p -> %p', (text, expected) => {
    expect(parseConfirmation(text)).toBe(expected);
  });
});

describe('looksLikeRating', () => {
  it.each([
    ['4', true],
    [' 10 ', true],
    ['4,5', true],
    ['nota 4', false],
    ['ótimo', false],
  ])('%p -> %p', (text, expected) => {
    expect(looksLikeRating(text)).toBe(expected);
  });
});
