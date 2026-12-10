import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { EventWorkerController } from './event-worker.controller';
import { EventWorkerService } from './event-worker.service';
import { EventDataDto } from '@app/shared/dtos';
import { ContextOptions } from '@app/shared/enums';
import { JwtAuthGuard } from '@app/auth';

describe('EventWorkerController', () => {
  let controller: EventWorkerController;
  let service: EventWorkerService;

  const mockService = {
    emitEvent: jest.fn(),
  };

  const dto: EventDataDto = {
    event: ContextOptions.APPOINTMENT_CREATED,
    appointmentId: '123',
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [EventWorkerController],
      providers: [{ provide: EventWorkerService, useValue: mockService }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<EventWorkerController>(EventWorkerController);
    service = module.get<EventWorkerService>(EventWorkerService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should call emitEvent with correct data', async () => {
    await controller.emitEvent(dto);

    expect(service.emitEvent).toHaveBeenCalledWith(dto, undefined);
    expect(service.emitEvent).toHaveBeenCalledTimes(1);
  });

  it('should return the result of the service', async () => {
    mockService.emitEvent.mockResolvedValueOnce({
      eventId: 10,
      duplicate: false,
    });

    await expect(controller.emitEvent(dto, 'crm-evt-1')).resolves.toEqual({
      eventId: 10,
      duplicate: false,
    });
  });

  it('should pass the trimmed Idempotency-Key header to the service', async () => {
    await controller.emitEvent(dto, '  crm-evt-1  ');

    expect(service.emitEvent).toHaveBeenCalledWith(dto, 'crm-evt-1');
  });

  it('should ignore a blank Idempotency-Key header', async () => {
    await controller.emitEvent(dto, '   ');

    expect(service.emitEvent).toHaveBeenCalledWith(dto, undefined);
  });

  it('should reject an Idempotency-Key longer than 200 characters', async () => {
    await expect(controller.emitEvent(dto, 'x'.repeat(201))).rejects.toThrow(
      BadRequestException,
    );
    expect(service.emitEvent).not.toHaveBeenCalled();
  });
});
