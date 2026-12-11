import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfirmAppointmentUseCase } from './confirm-appointment.use-case'; // Import the target use case
import { AppointmentRepository } from '../../infrastructure/repositories/appointment.repository';
import { LoggingService } from '@app/logging';
import { AppointmentStatus } from '@app/shared/enums';
import { OutboxRelay } from '@app/outbox';
import { TextGenerator } from '../ports/text-generator.port';
import { EventDataDto, MessageDataDto } from '@app/shared/dtos';
import {
  ContextOptions,
  InternalContextOptions,
  QueuesEnum,
} from '@app/shared/enums'; // Assuming ContextOptions might be used in EventDataDto

// Mock dependencies (same structure as before)
const mockAppointmentRepository = {
  getAppointmentById: jest.fn(),
};

const mockLoggingService = {
  eventProcessed: jest.fn(),
  eventSkipped: jest.fn(),
  findById: jest.fn(),
};

/** When the event was received (its MessageLog row) */
const eventReceivedAt = new Date(Date.now() - 60 * 60 * 1000);

const mockOutboxRelay = {
  nudge: jest.fn(),
};

const mockGenerativeAI = {
  generateContent: jest.fn(),
};

// The use case logs the error's class and stack frames, not its message,
// which can quote the patient's data.
const errorLogSpy = jest
  .spyOn(Logger.prototype, 'error')
  .mockImplementation(() => {});
const loggedText = () => errorLogSpy.mock.calls.flat().join('\n');

describe('ConfirmAppointmentUseCase', () => {
  let useCase: ConfirmAppointmentUseCase; // Type updated

  beforeEach(async () => {
    // Reset mocks before each test
    jest.clearAllMocks();
    mockLoggingService.findById.mockResolvedValue({
      receivedAt: eventReceivedAt,
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ConfirmAppointmentUseCase, // Provide the target use case
        {
          provide: AppointmentRepository,
          useValue: mockAppointmentRepository,
        },
        {
          provide: LoggingService,
          useValue: mockLoggingService,
        },
        {
          provide: OutboxRelay,
          useValue: mockOutboxRelay,
        },
        {
          provide: TextGenerator,
          useValue: mockGenerativeAI,
        },
      ],
    }).compile();

    useCase = module.get<ConfirmAppointmentUseCase>(ConfirmAppointmentUseCase); // Get the target use case
  });

  it('should be defined', () => {
    expect(useCase).toBeDefined();
  });

  // ==========================================================================
  // Test Scenarios for execute()
  // ==========================================================================
  describe('execute', () => {
    const eventData: EventDataDto = {
      appointmentId: '456', // Different ID for clarity
      eventId: 910,
      event: ContextOptions.CONFIRM_APPOINTMENT, // Assuming this context exists
    };

    const mockAppointment = {
      id: eventData.appointmentId,
      // Pending and still ahead: the event applies (see staleReason).
      status: AppointmentStatus.PENDING,
      date_time: new Date(Date.now() + 24 * 60 * 60 * 1000),
      Patient: {
        id: 2,
        name: 'Maria',
        phone: '+5511987654321',
        gender: 'Female',
        age: 45,
      },
      // Add other necessary appointment fields if they exist
    };

    const generatedConfirmationMessage =
      'Olá Maria, seu agendamento para 15/11/2024 às 14:30 está confirmado! Se precisar reagendar ou tiver dúvidas, entre em contato. Contato: 19998682834';

    it('should successfully process event, generate confirmation message, log, and emit to queue', async () => {
      // Arrange
      mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce(
        mockAppointment,
      );
      mockGenerativeAI.generateContent.mockResolvedValueOnce(
        generatedConfirmationMessage,
      );
      mockLoggingService.eventProcessed.mockResolvedValueOnce(undefined);

      // Act
      await useCase.execute(eventData);

      // Assert
      // 1. Check repository call
      expect(
        mockAppointmentRepository.getAppointmentById,
      ).toHaveBeenCalledTimes(1);
      expect(mockAppointmentRepository.getAppointmentById).toHaveBeenCalledWith(
        eventData.appointmentId,
      );

      // 2. Check GenAI call (prompt details might differ slightly for confirmation)
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledTimes(1);
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledWith(
        expect.stringContaining(mockAppointment.Patient.name),
      );
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledWith(
        expect.stringContaining(mockAppointment.date_time.toString()),
      );
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledWith(
        expect.stringContaining('want to confirm'), // Check for confirmation intent in prompt
      );

      // 3. Check logging call (success)
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledWith(
        {
          id: eventData.eventId,
          contactInfo: mockAppointment.Patient.phone,
          msgContent: generatedConfirmationMessage, // Check for the confirmation message
        },
        expect.any(Function),
      );
      expect(mockLoggingService.eventProcessed).not.toHaveBeenCalledWith(
        expect.objectContaining({ msgError: expect.any(String) }),
      );

      // 4. The WhatsApp to send is saved with the outcome (outbox)
      const outbox = mockLoggingService.eventProcessed.mock.calls[0][1];
      expect(outbox(eventData.eventId)).toEqual([
        {
          queue: QueuesEnum.MESSAGE_WORKER,
          pattern: InternalContextOptions.SEND_MESSAGE,
          payload: {
            ...new MessageDataDto(
              generatedConfirmationMessage,
              mockAppointment.Patient.phone,
              eventData.eventId,
            ),
          },
        },
      ]);
      expect(mockOutboxRelay.nudge).toHaveBeenCalledTimes(1);

      // 5. Check nothing was logged as an error
      expect(errorLogSpy).not.toHaveBeenCalled();
    });

    it.each([AppointmentStatus.CONFIRMED, AppointmentStatus.CANCELLED])(
      'skips the event of an appointment %s after it, before calling the LLM',
      async (status) => {
        const logSpy = jest
          .spyOn(Logger.prototype, 'log')
          .mockImplementation(() => {});
        mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce({
          ...mockAppointment,
          status,
          status_changed_at: new Date(eventReceivedAt.getTime() + 1000),
        });

        await useCase.execute(eventData);

        expect(mockLoggingService.findById).toHaveBeenCalledWith(
          eventData.eventId,
        );
        expect(mockLoggingService.eventSkipped).toHaveBeenCalledWith(
          eventData.eventId,
        );
        expect(logSpy).toHaveBeenCalledWith(
          `Event ${eventData.eventId} skipped: appointment 456 was ${status} after the event`,
        );
        expect(mockGenerativeAI.generateContent).not.toHaveBeenCalled();
        expect(mockLoggingService.eventProcessed).not.toHaveBeenCalled();
        expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
        expect(errorLogSpy).not.toHaveBeenCalled();
        logSpy.mockRestore();
      },
    );

    it('still asks about an appointment confirmed before the event, as a rescheduled one', async () => {
      mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce({
        ...mockAppointment,
        status: AppointmentStatus.CONFIRMED,
        status_changed_at: new Date(eventReceivedAt.getTime() - 1000),
      });
      mockGenerativeAI.generateContent.mockResolvedValueOnce('Olá');

      await useCase.execute(eventData);

      expect(mockLoggingService.eventSkipped).not.toHaveBeenCalled();
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledWith(
        expect.objectContaining({ id: eventData.eventId, msgContent: 'Olá' }),
        expect.any(Function),
      );
    });

    it('records an error when the skip cannot be saved', async () => {
      mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce({
        ...mockAppointment,
        date_time: new Date(Date.now() - 60 * 1000),
      });
      mockLoggingService.eventSkipped.mockRejectedValueOnce(
        new Error('claim taken over'),
      );

      await useCase.execute(eventData);

      expect(errorLogSpy).toHaveBeenCalledWith(
        `Event ${eventData.eventId} failed (Error)`,
        expect.stringContaining('at '),
      );
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledWith({
        id: eventData.eventId,
        msgError: expect.stringContaining('claim taken over'),
      });
      expect(mockGenerativeAI.generateContent).not.toHaveBeenCalled();
    });

    it('skips the event once the appointment has started', async () => {
      mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce({
        ...mockAppointment,
        date_time: new Date(Date.now() - 60 * 1000),
      });

      await useCase.execute(eventData);

      expect(mockLoggingService.eventSkipped).toHaveBeenCalledWith(
        eventData.eventId,
      );
      expect(mockGenerativeAI.generateContent).not.toHaveBeenCalled();
      expect(mockLoggingService.eventProcessed).not.toHaveBeenCalled();
    });

    it('should log error if appointment is not found', async () => {
      // Arrange
      mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce(null);

      // Act
      await useCase.execute(eventData);

      // Assert
      expect(
        mockAppointmentRepository.getAppointmentById,
      ).toHaveBeenCalledTimes(1);
      expect(mockAppointmentRepository.getAppointmentById).toHaveBeenCalledWith(
        eventData.appointmentId,
      );
      expect(errorLogSpy).toHaveBeenCalledTimes(1);
      expect(errorLogSpy).toHaveBeenCalledWith(
        `Event ${eventData.eventId} failed (Error)`,
        expect.stringContaining('at '),
      );
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledWith({
        id: eventData.eventId,
        msgError: expect.stringContaining('Agendamento não encontrado.'),
      });
      expect(mockGenerativeAI.generateContent).not.toHaveBeenCalled();
      expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
      expect(mockLoggingService.eventProcessed).not.toHaveBeenCalledWith(
        expect.objectContaining({ msgContent: expect.any(String) }),
      );
    });

    it('should log error if GenAI fails to generate content', async () => {
      // Arrange
      const genAiError = new Error('GenAI Confirmation Error');
      mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce(
        mockAppointment,
      );
      mockGenerativeAI.generateContent.mockRejectedValueOnce(genAiError);

      // Act
      await useCase.execute(eventData);

      // Assert
      expect(
        mockAppointmentRepository.getAppointmentById,
      ).toHaveBeenCalledTimes(1);
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledTimes(1);
      expect(errorLogSpy).toHaveBeenCalledTimes(1);
      expect(errorLogSpy).toHaveBeenCalledWith(
        `Event ${eventData.eventId} failed (Error)`,
        expect.stringContaining('at '),
      );
      expect(loggedText()).not.toContain(genAiError.message);
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledWith({
        id: eventData.eventId,
        msgError: `${genAiError}`,
      });
      expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
      expect(mockLoggingService.eventProcessed).not.toHaveBeenCalledWith(
        expect.objectContaining({ msgContent: expect.any(String) }),
      );
    });

    it('should log error if loggingService.eventProcessed (success log) fails', async () => {
      // Arrange
      const loggingError = new Error('Logging Confirmation Error');
      mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce(
        mockAppointment,
      );
      mockGenerativeAI.generateContent.mockResolvedValueOnce(
        generatedConfirmationMessage,
      );
      mockLoggingService.eventProcessed.mockRejectedValueOnce(loggingError); // Fail on first call

      // Act
      await useCase.execute(eventData);

      // Assert
      expect(
        mockAppointmentRepository.getAppointmentById,
      ).toHaveBeenCalledTimes(1);
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledTimes(2); // Success (failed) + Error
      expect(errorLogSpy).toHaveBeenCalledTimes(1);
      expect(errorLogSpy).toHaveBeenCalledWith(
        `Event ${eventData.eventId} failed (Error)`,
        expect.stringContaining('at '),
      );
      expect(loggedText()).not.toContain(loggingError.message);
      expect(mockLoggingService.eventProcessed).toHaveBeenNthCalledWith(2, {
        id: eventData.eventId,
        msgError: `${loggingError}`,
      });
      expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
    });
  });
});
