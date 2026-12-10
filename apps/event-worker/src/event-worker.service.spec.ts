import { EventWorkerService } from './event-worker.service';
import { ContextOptions, QueuesEnum } from '@app/shared/enums';
import { EventDataDto } from '@app/shared/dtos';
import type { OutboxFor } from '@app/database';
import { OutboxRelay } from '@app/outbox';
import { Test, TestingModule } from '@nestjs/testing';
import { LoggingService } from '@app/logging';
import { Logger } from '@nestjs/common';

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

describe('EventWorkerService', () => {
  let eventWorkerService: EventWorkerService;

  const outboxRelay = { nudge: jest.fn() };
  const loggingService = {
    eventReceived: jest.fn(),
    findByIdempotencyKey: jest.fn(),
  };

  /** The outbox messages emitEvent saved with the event that got `id`. */
  const outboxFor = (id: number) => {
    const build: OutboxFor = loggingService.eventReceived.mock.calls[0][1];
    return build(id);
  };

  const data: EventDataDto = {
    event: ContextOptions.APPOINTMENT_CREATED,
    patientId: '123',
    appointmentId: '456',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    loggingService.eventReceived.mockResolvedValue(1);
    loggingService.findByIdempotencyKey.mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EventWorkerService,
        { provide: OutboxRelay, useValue: outboxRelay },
        { provide: LoggingService, useValue: loggingService },
      ],
    }).compile();

    eventWorkerService = module.get<EventWorkerService>(EventWorkerService);
  });

  it('should be defined', () => {
    expect(eventWorkerService).toBeDefined();
  });

  describe('emitEvent', () => {
    it('saves the event with its message for chatbot-core and nudges the relay', async () => {
      const result = await eventWorkerService.emitEvent(data);

      expect(loggingService.eventReceived).toHaveBeenCalledWith(
        {
          appointmentId: 456,
          contextType: data.event,
          idempotencyKey: undefined,
        },
        expect.any(Function),
      );
      expect(outboxFor(1)).toEqual([
        {
          queue: QueuesEnum.CHATBOT,
          pattern: data.event,
          payload: { eventId: 1, ...data },
        },
      ]);
      expect(outboxRelay.nudge).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ eventId: 1, duplicate: false });
    });

    it('publishes the stored eventId and only the known fields', async () => {
      const body = { ...data, eventId: 999, Body: 'injected', admin: true };

      await eventWorkerService.emitEvent(body as EventDataDto);

      expect(outboxFor(7)[0].payload).toEqual({
        eventId: 7,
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
      expect(outboxRelay.nudge).not.toHaveBeenCalled();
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
        expect.any(Function),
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
      expect(outboxRelay.nudge).not.toHaveBeenCalled();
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
      expect(outboxRelay.nudge).not.toHaveBeenCalled();
    });

    it('should rethrow when registering fails for another reason', async () => {
      loggingService.eventReceived.mockRejectedValueOnce(new Error('db down'));

      await expect(
        eventWorkerService.emitEvent(data, 'crm-evt-1'),
      ).rejects.toThrow('Error while emitting event: Error: db down');
    });
  });
});
