import { Test, TestingModule } from '@nestjs/testing';
import {
  CLAIM_LEASE_MS,
  CLAIM_RENEW_INTERVAL_MS,
  LoggingService,
} from './logging.service';
import { Logger } from '@nestjs/common';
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
      claim: jest.fn(),
      renewClaim: jest.fn(),
      findByIdempotencyKey: jest.fn(),
      findById: jest.fn(),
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
    it("saves the patient's number when the event names one", async () => {
      (mockLoggingRepository.create as jest.Mock).mockResolvedValue(1);

      await service.eventReceived({
        appointmentId: 1,
        contextType: ContextOptions.APPOINTMENT_CREATED,
        patientPhone: '+5511999999999',
      });

      expect(mockLoggingRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ patientPhone: '+5511999999999' }),
      );
    });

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
    it('moves a patient message from received to processing, with a lease', async () => {
      (mockLoggingRepository.claim as jest.Mock).mockResolvedValue({
        outcome: 'claimed',
        token: 't',
      });

      await expect(service.claimMessage(8)).resolves.toEqual({
        outcome: 'claimed',
        token: 't',
      });
      expect(mockLoggingRepository.claim).toHaveBeenCalledWith(
        8,
        { in: [LogStatus.MESSAGE_RECEIVED] },
        LogStatus.MESSAGE_PROCESSING,
        CLAIM_LEASE_MS,
      );
    });
  });

  describe('claimSend', () => {
    it('claims a send from any status before sending but a skip, with a lease', async () => {
      (mockLoggingRepository.claim as jest.Mock).mockResolvedValue({
        outcome: 'done',
      });

      await expect(service.claimSend(9)).resolves.toEqual({ outcome: 'done' });
      expect(mockLoggingRepository.claim).toHaveBeenCalledWith(
        9,
        {
          notIn: [
            LogStatus.MESSAGE_SENDING,
            LogStatus.MESSAGE_SENT,
            LogStatus.EVENT_SKIPPED,
          ],
        },
        LogStatus.MESSAGE_SENDING,
        CLAIM_LEASE_MS,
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
    it('moves the event from received to processing, with a lease', async () => {
      (mockLoggingRepository.claim as jest.Mock).mockResolvedValue({
        outcome: 'claimed',
        token: 't',
      });

      await expect(service.claimEvent(7)).resolves.toEqual({
        outcome: 'claimed',
        token: 't',
      });
      expect(mockLoggingRepository.claim).toHaveBeenCalledWith(
        7,
        { in: [LogStatus.EVENT_RECEIVED] },
        LogStatus.EVENT_PROCESSING,
        CLAIM_LEASE_MS,
      );
    });

    it('passes on that another consumer holds the event', async () => {
      (mockLoggingRepository.claim as jest.Mock).mockResolvedValue({
        outcome: 'held',
      });

      await expect(service.claimEvent(7)).resolves.toEqual({ outcome: 'held' });
    });
  });

  describe('holdClaim', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    });
    afterEach(() => jest.useRealTimers());

    /** A handler that finishes when the test says so */
    function slowHandler() {
      let finish!: (value: string) => void;
      const done = new Promise<string>((resolve) => (finish = resolve));
      return { run: () => done, finish };
    }

    it('renews the lease while the handler runs, and stops after', async () => {
      (mockLoggingRepository.renewClaim as jest.Mock).mockResolvedValue(true);
      const handler = slowHandler();

      const held = service.holdClaim(7, 'token-a', handler.run);
      await jest.advanceTimersByTimeAsync(CLAIM_RENEW_INTERVAL_MS * 3);
      handler.finish('result');

      await expect(held).resolves.toBe('result');
      expect(mockLoggingRepository.renewClaim).toHaveBeenCalledTimes(3);
      expect(mockLoggingRepository.renewClaim).toHaveBeenCalledWith(
        7,
        'token-a',
        CLAIM_LEASE_MS,
      );
      await jest.advanceTimersByTimeAsync(CLAIM_RENEW_INTERVAL_MS * 3);
      expect(mockLoggingRepository.renewClaim).toHaveBeenCalledTimes(3);
    });

    it('fences the outcome saved on the claimed row with the claim token', async () => {
      const outbox = jest.fn();

      await service.holdClaim(7, 'token-a', async () => {
        await service.eventProcessed({ id: 7 }, outbox);
        await service.messageSent({ id: 7, sid: 'SM1' });
        // Another row, say one the handler creates, is not fenced.
        await service.messageProcessed({ id: 8 });
      });

      expect(mockLoggingRepository.update).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ status: LogStatus.EVENT_PROCESSED }),
        outbox,
        'token-a',
      );
      expect(mockLoggingRepository.update).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ status: LogStatus.MESSAGE_SENT }),
        undefined,
        'token-a',
      );
      expect(mockLoggingRepository.update).toHaveBeenLastCalledWith(
        8,
        expect.objectContaining({ status: LogStatus.MESSAGE_PROCESSED }),
      );
    });

    it('does not fence an update made outside holdClaim', async () => {
      await service.holdClaim(7, 'token-a', async () => undefined);
      await service.eventProcessed({ id: 7 });

      expect(mockLoggingRepository.update).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ status: LogStatus.EVENT_PROCESSED }),
      );
    });

    it('renews often enough that one failed renewal does not lose the claim', () => {
      expect(CLAIM_RENEW_INTERVAL_MS * 2).toBeLessThan(CLAIM_LEASE_MS);
    });

    it('keeps the handler running when a renewal fails, and stops when it throws', async () => {
      (mockLoggingRepository.renewClaim as jest.Mock)
        .mockRejectedValueOnce(new Error('db blip'))
        .mockResolvedValueOnce(false);
      let fail!: (error: Error) => void;
      const failing = new Promise<never>((_, reject) => (fail = reject));

      const held = service.holdClaim(7, 'token-a', () => failing);
      const outcome = expect(held).rejects.toThrow('handler failed');
      await jest.advanceTimersByTimeAsync(CLAIM_RENEW_INTERVAL_MS * 2);
      fail(new Error('handler failed'));
      await outcome;

      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        'Row 7: could not renew the claim (Error)',
      );
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        'Row 7: the claim was taken over, not renewed',
      );
      await jest.advanceTimersByTimeAsync(CLAIM_RENEW_INTERVAL_MS * 3);
      expect(mockLoggingRepository.renewClaim).toHaveBeenCalledTimes(2);
    });
  });

  describe('eventSkipped', () => {
    it('marks the event as skipped, with no contact or message', async () => {
      await service.eventSkipped(7);

      expect(mockLoggingRepository.update).toHaveBeenCalledWith(7, {
        status: LogStatus.EVENT_SKIPPED,
      });
    });

    it('is fenced by the claim token inside holdClaim', async () => {
      await service.holdClaim(7, 'token-a', () => service.eventSkipped(7));

      expect(mockLoggingRepository.update).toHaveBeenCalledWith(
        7,
        { status: LogStatus.EVENT_SKIPPED },
        undefined,
        'token-a',
      );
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
    it("saves the patient's number in the form sends use, for the send gate", async () => {
      (mockLoggingRepository.create as jest.Mock).mockResolvedValue(1);

      await service.messageReceived({
        from: 'whatsapp:+5511999999999',
        body: 'sim',
      });

      expect(mockLoggingRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          contactInfo: 'whatsapp:+5511999999999',
          patientPhone: '+5511999999999',
        }),
      );
    });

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

    it('should look up a log by id', async () => {
      const log = { id: 7, receivedAt: new Date('2026-12-09T18:00:00Z') };
      (mockLoggingRepository.findById as jest.Mock).mockResolvedValue(log);

      await expect(service.findById(7)).resolves.toBe(log);
      expect(mockLoggingRepository.findById).toHaveBeenCalledWith(7);
    });
  });
});
