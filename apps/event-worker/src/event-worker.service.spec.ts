import { EventWorkerService } from './event-worker.service';
import { ContextOptions } from '@app/shared/enums';
import { EventDataDto } from '@app/shared/dtos';
import { QueueClient } from '@app/queue';
import { Test, TestingModule } from '@nestjs/testing';
import { LoggingService } from '@app/logging';
import { Logger } from '@nestjs/common';

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

describe('EventWorkerService', () => {
  let eventWorkerService: EventWorkerService;

  const queueClient = { emit: jest.fn() };
  const loggingService = {
    eventReceived: jest.fn(),
    eventFailed: jest.fn(),
    findByIdempotencyKey: jest.fn(),
  };

  const data: EventDataDto = {
    event: ContextOptions.APPOINTMENT_CREATED,
    patientId: '123',
    appointmentId: '456',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    queueClient.emit.mockResolvedValue(undefined);
    loggingService.eventReceived.mockResolvedValue(1);
    loggingService.eventFailed.mockResolvedValue(undefined);
    loggingService.findByIdempotencyKey.mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EventWorkerService,
        { provide: QueueClient, useValue: queueClient },
        { provide: LoggingService, useValue: loggingService },
      ],
    }).compile();

    eventWorkerService = module.get<EventWorkerService>(EventWorkerService);
  });

  it('should be defined', () => {
    expect(eventWorkerService).toBeDefined();
  });

  describe('emitEvent', () => {
    it('should register and emit the event', async () => {
      const result = await eventWorkerService.emitEvent(data);

      expect(loggingService.eventReceived).toHaveBeenCalledWith({
        appointmentId: 456,
        contextType: data.event,
        idempotencyKey: undefined,
      });
      expect(queueClient.emit).toHaveBeenCalledWith(data.event, {
        eventId: 1,
        ...data,
      });
      expect(result).toEqual({ eventId: 1, duplicate: false });
    });

    it('publishes the stored eventId and only the known fields', async () => {
      const body = { ...data, eventId: 999, Body: 'injected', admin: true };

      await eventWorkerService.emitEvent(body as EventDataDto);

      expect(queueClient.emit).toHaveBeenCalledWith(data.event, {
        eventId: 1,
        event: data.event,
        appointmentId: data.appointmentId,
        patientId: data.patientId,
      });
    });

    it('should throw error when data is null', async () => {
      await expect(eventWorkerService.emitEvent(null)).rejects.toThrow(
        'EventDataDto is null or undefined',
      );
    });

    it('should throw error when event is null', async () => {
      const invalid = new EventDataDto();
      invalid.event = null;

      await expect(eventWorkerService.emitEvent(invalid)).rejects.toThrow(
        'Event is null or undefined',
      );
    });

    it('should throw error when registering the event fails', async () => {
      loggingService.eventReceived.mockRejectedValueOnce(new Error('db down'));

      await expect(eventWorkerService.emitEvent(data)).rejects.toThrow(
        'Error while emitting event: Error: db down',
      );
      expect(queueClient.emit).not.toHaveBeenCalled();
    });

    it('should mark the event as failed when the queue rejects it', async () => {
      queueClient.emit.mockRejectedValueOnce(new Error('broker unavailable'));

      await expect(eventWorkerService.emitEvent(data)).rejects.toThrow(
        'Error while emitting event',
      );
      expect(loggingService.eventFailed).toHaveBeenCalledWith({
        id: 1,
        msgError: 'Error: broker unavailable',
      });
    });
  });

  describe('emitEvent with Idempotency-Key', () => {
    it('should store the namespaced key with the event', async () => {
      await eventWorkerService.emitEvent(data, 'crm-evt-1');

      expect(loggingService.findByIdempotencyKey).toHaveBeenCalledWith(
        'event:crm-evt-1',
      );
      expect(loggingService.eventReceived).toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: 'event:crm-evt-1' }),
      );
    });

    it('should not emit again for a key that was already processed', async () => {
      loggingService.findByIdempotencyKey.mockResolvedValueOnce({
        id: 42,
        idempotencyKey: 'event:crm-evt-1',
      });

      const result = await eventWorkerService.emitEvent(data, 'crm-evt-1');

      expect(result).toEqual({ eventId: 42, duplicate: true });
      expect(loggingService.eventReceived).not.toHaveBeenCalled();
      expect(queueClient.emit).not.toHaveBeenCalled();
    });

    it('should treat a concurrent delivery that hit the unique constraint as duplicate', async () => {
      loggingService.findByIdempotencyKey
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 42, idempotencyKey: 'event:crm-evt-1' });
      loggingService.eventReceived.mockRejectedValueOnce(
        new Error(
          'Unique constraint failed on the fields: (`idempotency_key`)',
        ),
      );

      const result = await eventWorkerService.emitEvent(data, 'crm-evt-1');

      expect(result).toEqual({ eventId: 42, duplicate: true });
      expect(queueClient.emit).not.toHaveBeenCalled();
    });

    it('should rethrow when registering fails for another reason', async () => {
      loggingService.eventReceived.mockRejectedValueOnce(new Error('db down'));

      await expect(
        eventWorkerService.emitEvent(data, 'crm-evt-1'),
      ).rejects.toThrow('Error while emitting event: Error: db down');
    });
  });
});
