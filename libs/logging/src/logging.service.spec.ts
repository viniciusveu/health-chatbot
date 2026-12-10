import { Test, TestingModule } from '@nestjs/testing';
import { LoggingService } from './logging.service';
import { LoggingRepository } from './logging.repository';
import { LogDto } from '@app/shared/dtos';
import { LogType, LogStatus, ContextOptions } from '@app/shared/enums';
import { RepositoryFactory } from '@app/database/repository.factory';
import type { LoggingRepositoryInterface } from '@app/database';

describe('LoggingService', () => {
  let service: LoggingService;
  let repository: LoggingRepository;
  let mockLoggingRepository: Partial<LoggingRepositoryInterface>;

  beforeEach(async () => {
    mockLoggingRepository = {
      create: jest.fn(),
      update: jest.fn(),
      updateIfStatus: jest.fn(),
      findByIdempotencyKey: jest.fn(),
    };

    const mockRepositoryFactory = {
      getLoggingRepository: () => mockLoggingRepository,
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LoggingService,
        LoggingRepository,
        {
          provide: RepositoryFactory,
          useValue: mockRepositoryFactory,
        },
      ],
    }).compile();

    service = module.get<LoggingService>(LoggingService);
    repository = module.get<LoggingRepository>(LoggingRepository);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
    expect(repository).toBeDefined();
  });

  describe('eventReceived', () => {
    it('should create a log with INFO type and EVENT_RECEIVED status', async () => {
      const logData: Partial<LogDto> = {
        appointmentId: 1,
        contextType: ContextOptions.APPOINTMENT_CREATED,
      };
      const expectedLog = {
        type: LogType.INFO,
        status: LogStatus.EVENT_RECEIVED,
        appointmentId: 1,
        contextType: ContextOptions.APPOINTMENT_CREATED,
        receivedAt: expect.any(Date),
      };
      (mockLoggingRepository.create as jest.Mock).mockResolvedValue(1);

      const result = await service.eventReceived(logData);

      expect(mockLoggingRepository.create).toHaveBeenCalledWith(
        expect.objectContaining(expectedLog),
      );
      expect(result).toBe(1);
    });

    it('should create a log with ERROR type if msgError is provided', async () => {
      const logData: Partial<LogDto> = {
        appointmentId: 1,
        contextType: ContextOptions.APPOINTMENT_CREATED,
        msgError: 'error',
      };
      const expectedLog = {
        type: LogType.ERROR,
        status: LogStatus.EVENT_RECEIVED,
        appointmentId: 1,
        contextType: ContextOptions.APPOINTMENT_CREATED,
        receivedAt: expect.any(Date),
        msgError: 'error',
      };
      (mockLoggingRepository.create as jest.Mock).mockResolvedValue(1);

      await service.eventReceived(logData);

      expect(mockLoggingRepository.create).toHaveBeenCalledWith(
        expect.objectContaining(expectedLog),
      );
    });

    it('should throw an error if repository throws an error', async () => {
      const logData: Partial<LogDto> = {
        appointmentId: 1,
        contextType: ContextOptions.APPOINTMENT_CREATED,
      };
      (mockLoggingRepository.create as jest.Mock).mockRejectedValue(
        new Error('Repository error'),
      );

      await expect(service.eventReceived(logData)).rejects.toThrow(Error);
    });

    it('hands the outbox messages to the repository, to save in the same transaction', async () => {
      const outbox = jest.fn();
      (mockLoggingRepository.create as jest.Mock).mockResolvedValue(1);

      await service.eventReceived(
        { appointmentId: 1, contextType: ContextOptions.APPOINTMENT_CREATED },
        outbox,
      );

      expect(mockLoggingRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: LogStatus.EVENT_RECEIVED }),
        outbox,
      );
    });
  });

  describe('claimMessage', () => {
    it('moves a patient message from received to processing, only if still received', async () => {
      (mockLoggingRepository.updateIfStatus as jest.Mock).mockResolvedValue(
        true,
      );

      await expect(service.claimMessage(8)).resolves.toBe(true);
      expect(mockLoggingRepository.updateIfStatus).toHaveBeenCalledWith(
        8,
        { in: [LogStatus.MESSAGE_RECEIVED] },
        { status: LogStatus.MESSAGE_PROCESSING },
      );
    });
  });

  describe('claimSend', () => {
    it('claims a send from any status before sending', async () => {
      (mockLoggingRepository.updateIfStatus as jest.Mock).mockResolvedValue(
        false,
      );

      await expect(service.claimSend(9)).resolves.toBe(false);
      expect(mockLoggingRepository.updateIfStatus).toHaveBeenCalledWith(
        9,
        { notIn: [LogStatus.MESSAGE_SENDING, LogStatus.MESSAGE_SENT] },
        { status: LogStatus.MESSAGE_SENDING },
      );
    });
  });

  describe('outbox messages with an update', () => {
    it.each([
      ['eventProcessed', LogStatus.EVENT_PROCESSED],
      ['messageProcessed', LogStatus.MESSAGE_PROCESSED],
    ] as const)(
      '%s saves them in the same transaction',
      async (method, status) => {
        const outbox = jest.fn();

        await service[method]({ id: 7 }, outbox);

        expect(mockLoggingRepository.update).toHaveBeenCalledWith(
          7,
          expect.objectContaining({ status }),
          outbox,
        );
      },
    );

    it('messageReceived saves them with the new row', async () => {
      const outbox = jest.fn();
      (mockLoggingRepository.create as jest.Mock).mockResolvedValue(3);

      await service.messageReceived(
        { from: 'whatsapp:+55', body: 'oi' },
        outbox,
      );

      expect(mockLoggingRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: LogStatus.MESSAGE_RECEIVED }),
        outbox,
      );
    });
  });

  describe('claimEvent', () => {
    it('moves the event from received to processing, only if still received', async () => {
      (mockLoggingRepository.updateIfStatus as jest.Mock).mockResolvedValue(
        true,
      );

      await expect(service.claimEvent(7)).resolves.toBe(true);
      expect(mockLoggingRepository.updateIfStatus).toHaveBeenCalledWith(
        7,
        { in: [LogStatus.EVENT_RECEIVED] },
        { status: LogStatus.EVENT_PROCESSING },
      );
    });

    it('refuses an event that was already claimed', async () => {
      (mockLoggingRepository.updateIfStatus as jest.Mock).mockResolvedValue(
        false,
      );

      await expect(service.claimEvent(7)).resolves.toBe(false);
    });
  });

  describe('eventProcessed', () => {
    it('should update a log with EVENT_PROCESSED status', async () => {
      const logData: Partial<LogDto> = {
        id: 1,
        contactInfo: 'test',
        msgContent: 'test',
      };
      const expectedLog = {
        status: LogStatus.EVENT_PROCESSED,
        msgContent: 'test',
        contactInfo: 'test',
      };
      (mockLoggingRepository.update as jest.Mock).mockResolvedValue(undefined);

      await service.eventProcessed(logData);

      expect(mockLoggingRepository.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining(expectedLog),
      );
    });

    it('should update a log with ERROR type if msgError is provided', async () => {
      const logData: Partial<LogDto> = {
        id: 1,
        contactInfo: 'test',
        msgContent: 'test',
        msgError: 'error',
      };
      const expectedLog = {
        status: LogStatus.EVENT_PROCESSED,
        msgContent: 'test',
        contactInfo: 'test',
        msgError: 'error',
        type: LogType.ERROR,
      };
      (mockLoggingRepository.update as jest.Mock).mockResolvedValue(undefined);

      await service.eventProcessed(logData);

      expect(mockLoggingRepository.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining(expectedLog),
      );
    });

    it('should throw an error if repository throws an error', async () => {
      const logData: Partial<LogDto> = {
        id: 1,
        contactInfo: 'test',
        msgContent: 'test',
      };
      (mockLoggingRepository.update as jest.Mock).mockRejectedValue(
        new Error('Repository error'),
      );

      await expect(service.eventProcessed(logData)).rejects.toThrow(Error);
    });
  });

  describe('messageSent', () => {
    it('should update a log with MESSAGE_SENT status', async () => {
      const logData: Partial<LogDto> = {
        id: 1,
      };
      const expectedLog = {
        status: LogStatus.MESSAGE_SENT,
        sentAt: expect.any(Date),
      };
      (mockLoggingRepository.update as jest.Mock).mockResolvedValue(undefined);

      await service.messageSent(logData);

      expect(mockLoggingRepository.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining(expectedLog),
      );
    });

    it('should update a log with ERROR type if msgError is provided', async () => {
      const logData: Partial<LogDto> = {
        id: 1,
        msgError: 'error',
      };
      const expectedLog = {
        status: LogStatus.MESSAGE_SENT,
        sentAt: expect.any(Date),
        msgError: 'error',
        type: LogType.ERROR,
      };
      (mockLoggingRepository.update as jest.Mock).mockResolvedValue(undefined);

      await service.messageSent(logData);

      expect(mockLoggingRepository.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining(expectedLog),
      );
    });

    it('should throw an error if repository throws an error', async () => {
      const logData: Partial<LogDto> = {
        id: 1,
      };
      (mockLoggingRepository.update as jest.Mock).mockRejectedValue(
        new Error('Repository error'),
      );

      await expect(service.messageSent(logData)).rejects.toThrow(Error);
    });
  });

  describe('messageReceived', () => {
    it('should create a log with MESSAGE_RECEIVED status', async () => {
      const msgData = {
        from: 'test',
        body: 'test',
      };
      const expectedLog = {
        type: LogType.INFO,
        status: LogStatus.MESSAGE_RECEIVED,
        contactInfo: 'test',
        msgContent: 'test',
        receivedAt: expect.any(Date),
      };
      (mockLoggingRepository.create as jest.Mock).mockResolvedValue(1);

      const result = await service.messageReceived(msgData);

      expect(mockLoggingRepository.create).toHaveBeenCalledWith(
        expect.objectContaining(expectedLog),
      );
      expect(result).toBe(1);
    });

    it('should create a log with ERROR type if msgError is provided', async () => {
      const msgData = {
        from: 'test',
        body: 'test',
        msgError: 'error',
      };
      const expectedLog = {
        type: LogType.ERROR,
        status: LogStatus.MESSAGE_RECEIVED,
        contactInfo: 'test',
        msgContent: 'test',
        receivedAt: expect.any(Date),
        msgError: 'error',
      };
      (mockLoggingRepository.create as jest.Mock).mockResolvedValue(1);

      await service.messageReceived(msgData);

      expect(mockLoggingRepository.create).toHaveBeenCalledWith(
        expect.objectContaining(expectedLog),
      );
    });

    it('should throw an error if repository throws an error', async () => {
      const msgData = {
        from: 'test',
        body: 'test',
      };
      (mockLoggingRepository.create as jest.Mock).mockRejectedValue(
        new Error('Repository error'),
      );

      await expect(service.messageReceived(msgData)).rejects.toThrow(Error);
    });
  });

  describe('messageProcessed', () => {
    it('should update a log with MESSAGE_PROCESSED status', async () => {
      const logData: Partial<LogDto> = {
        id: 1,
        contextType: ContextOptions.APPOINTMENT_CREATED,
        appointmentId: 1,
      };
      const expectedLog = {
        status: LogStatus.MESSAGE_PROCESSED,
        contextType: ContextOptions.APPOINTMENT_CREATED,
        appointmentId: 1,
      };
      (mockLoggingRepository.update as jest.Mock).mockResolvedValue(undefined);

      await service.messageProcessed(logData);

      expect(mockLoggingRepository.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining(expectedLog),
      );
    });

    it('should update a log with ERROR type if msgError is provided', async () => {
      const logData: Partial<LogDto> = {
        id: 1,
        contextType: ContextOptions.APPOINTMENT_CREATED,
        appointmentId: 1,
        msgError: 'error',
      };
      const expectedLog = {
        status: LogStatus.MESSAGE_PROCESSED,
        contextType: ContextOptions.APPOINTMENT_CREATED,
        appointmentId: 1,
        msgError: 'error',
        type: LogType.ERROR,
      };
      (mockLoggingRepository.update as jest.Mock).mockResolvedValue(undefined);

      await service.messageProcessed(logData);

      expect(mockLoggingRepository.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining(expectedLog),
      );
    });

    it('should throw an error if repository throws an error', async () => {
      const logData: Partial<LogDto> = {
        id: 1,
        contextType: ContextOptions.APPOINTMENT_CREATED,
        appointmentId: 1,
      };
      (mockLoggingRepository.update as jest.Mock).mockRejectedValue(
        new Error('Repository error'),
      );

      await expect(service.messageProcessed(logData)).rejects.toThrow(Error);
    });
  });

  describe('idempotency', () => {
    it('should store the idempotency key when registering an event', async () => {
      (mockLoggingRepository.create as jest.Mock).mockResolvedValue(7);

      await service.eventReceived({
        appointmentId: 1,
        contextType: ContextOptions.APPOINTMENT_CREATED,
        idempotencyKey: 'event:crm-evt-1',
      });

      expect(mockLoggingRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: 'event:crm-evt-1' }),
      );
    });

    it('should store the idempotency key when registering a message', async () => {
      (mockLoggingRepository.create as jest.Mock).mockResolvedValue(8);

      await service.messageReceived({
        from: 'whatsapp:+5511999999999',
        body: 'sim',
        idempotencyKey: 'twilio:SM1',
      });

      expect(mockLoggingRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: 'twilio:SM1' }),
      );
    });

    it('should look up a log by idempotency key', async () => {
      const log = { id: 7, idempotencyKey: 'event:crm-evt-1' };
      (
        mockLoggingRepository.findByIdempotencyKey as jest.Mock
      ).mockResolvedValue(log);

      await expect(
        service.findByIdempotencyKey('event:crm-evt-1'),
      ).resolves.toBe(log);
      expect(mockLoggingRepository.findByIdempotencyKey).toHaveBeenCalledWith(
        'event:crm-evt-1',
      );
    });
  });
});
