import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { GetAppointmentFeedbackUseCase } from './get-appointment-feedback.use-case'; // Import the target use case
import { AppointmentRepository } from '../../infrastructure/repositories/appointment.repository';
import { LoggingService } from '@app/logging';
import { AppointmentStatus } from '@app/shared/enums';
import { FeedbackRepository } from '../../infrastructure/repositories/feedback.repository';
import { OutboxRelay } from '@app/outbox';
import { TextGenerator } from '../ports/text-generator.port';
import { EventDataDto, MessageDataDto } from '@app/shared/dtos';
import {
  ContextOptions,
  InternalContextOptions,
  QueuesEnum,
} from '@app/shared/enums';

// Mock dependencies
const mockAppointmentRepository = {
  getAppointmentById: jest.fn(),
};

const mockLoggingService = {
  eventProcessed: jest.fn(),
  eventSkipped: jest.fn(),
};

const mockFeedbackRepository = {
  hasAppointmentFeedback: jest.fn(),
};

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

describe('GetAppointmentFeedbackUseCase', () => {
  let useCase: GetAppointmentFeedbackUseCase; // Type updated

  beforeEach(async () => {
    // Reset mocks before each test
    jest.clearAllMocks();
    mockFeedbackRepository.hasAppointmentFeedback.mockResolvedValue(false);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GetAppointmentFeedbackUseCase, // Provide the target use case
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
        {
          provide: TextGenerator,
          useValue: mockGenerativeAI,
        },
      ],
    }).compile();

    useCase = module.get<GetAppointmentFeedbackUseCase>(
      GetAppointmentFeedbackUseCase,
    ); // Get the target use case
  });

  it('should be defined', () => {
    expect(useCase).toBeDefined();
  });

  // ==========================================================================
  // Test Scenarios for execute()
  // ==========================================================================
  describe('execute', () => {
    const eventData: EventDataDto = {
      appointmentId: '789', // Different ID for clarity
      eventId: 1112,
      event: ContextOptions.COLLECT_FEEDBACK, // Assuming this context exists
    };

    const mockAppointment = {
      id: eventData.appointmentId,
      status: AppointmentStatus.FINISHED,
      date_time: new Date('2024-12-01T09:00:00Z'),
      Patient: {
        id: 3,
        name: 'Carlos',
        phone: '+5521912345678',
        gender: 'Male',
        age: 50,
      },
      // Add other necessary appointment fields if they exist
    };

    const generatedFeedbackMessage =
      'Olá Carlos, como você avalia sua consulta de 01/12/2024 às 09:00? Responda com uma nota de 0 a 5.';

    it('should successfully process event, generate feedback request message, log, and emit to queue', async () => {
      // Arrange
      mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce(
        mockAppointment,
      );
      mockGenerativeAI.generateContent.mockResolvedValueOnce(
        generatedFeedbackMessage,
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

      // 2. Check GenAI call
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledTimes(1);
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledWith(
        expect.stringContaining(mockAppointment.Patient.name),
      );
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledWith(
        expect.stringContaining(mockAppointment.date_time.toString()),
      );
      expect(mockGenerativeAI.generateContent).toHaveBeenCalledWith(
        expect.stringContaining(
          'how much they like the consultation from 0 to 5',
        ), // Check for feedback intent in prompt
      );

      // 3. Check logging call (success)
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.eventProcessed).toHaveBeenCalledWith(
        {
          id: eventData.eventId,
          contactInfo: mockAppointment.Patient.phone,
          msgContent: generatedFeedbackMessage, // Check for the feedback message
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
              generatedFeedbackMessage,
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

    it('skips the event of an appointment already rated, before calling the LLM', async () => {
      const logSpy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => {});
      mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce(
        mockAppointment,
      );
      mockFeedbackRepository.hasAppointmentFeedback.mockResolvedValueOnce(true);

      await useCase.execute(eventData);

      expect(
        mockFeedbackRepository.hasAppointmentFeedback,
      ).toHaveBeenCalledWith(mockAppointment.id);
      expect(mockLoggingService.eventSkipped).toHaveBeenCalledWith(
        eventData.eventId,
      );
      expect(logSpy).toHaveBeenCalledWith(
        `Event ${eventData.eventId} skipped: appointment 789 was already rated`,
      );
      expect(mockGenerativeAI.generateContent).not.toHaveBeenCalled();
      expect(mockLoggingService.eventProcessed).not.toHaveBeenCalled();
      expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
      logSpy.mockRestore();
    });

    it('skips the event of a cancelled appointment', async () => {
      mockAppointmentRepository.getAppointmentById.mockResolvedValueOnce({
        ...mockAppointment,
        status: AppointmentStatus.CANCELLED,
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
      const genAiError = new Error('GenAI Feedback Error');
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

    // Add tests for logging failure and queue emit failure similar to the other spec files if needed
    // (They follow the same pattern, just adjusting the mocks and assertions)
  });
});
