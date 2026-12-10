import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HubSpotClient } from '@app/hubspot';
import { ContextOptions } from '@app/shared/enums';
import { EventWorkerService } from '../../event-worker.service';
import type { HubSpotWebhookEvent } from './hubspot-webhook-event';
import {
  HubSpotWebhookService,
  parseStageEvents,
} from './hubspot-webhook.service';

jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

const STAGE_EVENTS =
  'appointmentscheduled:appointment-created,confirm:confirm-appointment,closedwon:collect-feedback';

function stageChange(
  overrides: Partial<HubSpotWebhookEvent> = {},
): HubSpotWebhookEvent {
  return {
    eventId: 1001,
    subscriptionId: 1,
    portalId: 555,
    appId: 9,
    occurredAt: 1_765_300_000_000,
    subscriptionType: 'deal.propertyChange',
    attemptNumber: 0,
    objectId: 10,
    propertyName: 'dealstage',
    propertyValue: 'closedwon',
    ...overrides,
  };
}

function deal(id: string, dealstage: string, appointmentId: string | null) {
  return { id, properties: { dealstage, appointment_id: appointmentId } };
}

function buildService(env: Record<string, string> = {}) {
  const values = { HUBSPOT_DEAL_STAGE_EVENTS: STAGE_EVENTS, ...env };
  const configService = {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
  const hubSpotClient = { batchReadDeals: jest.fn() };
  const eventWorkerService = {
    emitEvent: jest.fn().mockResolvedValue({ eventId: 1, duplicate: false }),
  };

  const service = new HubSpotWebhookService(
    hubSpotClient as unknown as HubSpotClient,
    eventWorkerService as unknown as EventWorkerService,
    configService,
  );
  return { service, hubSpotClient, eventWorkerService };
}

describe('parseStageEvents', () => {
  it('maps pipeline stages to chatbot events', () => {
    expect(parseStageEvents(STAGE_EVENTS)).toEqual(
      new Map([
        ['appointmentscheduled', ContextOptions.APPOINTMENT_CREATED],
        ['confirm', ContextOptions.CONFIRM_APPOINTMENT],
        ['closedwon', ContextOptions.COLLECT_FEEDBACK],
      ]),
    );
  });

  it('returns an empty map when HubSpot is not configured', () => {
    expect(parseStageEvents(undefined).size).toBe(0);
  });

  it('fails at startup on an unknown chatbot event', () => {
    expect(() => parseStageEvents('closedwon:send-pizza')).toThrow(
      'Invalid HUBSPOT_DEAL_STAGE_EVENTS entry',
    );
  });
});

describe('HubSpotWebhookService', () => {
  it('emits the chatbot event mapped to the new deal stage', async () => {
    const { service, hubSpotClient, eventWorkerService } = buildService();
    hubSpotClient.batchReadDeals.mockResolvedValue([
      deal('10', 'closedwon', '42'),
    ]);

    const result = await service.handle([stageChange()]);

    expect(hubSpotClient.batchReadDeals).toHaveBeenCalledWith(
      ['10'],
      ['dealstage', 'appointment_id'],
    );
    expect(eventWorkerService.emitEvent).toHaveBeenCalledWith(
      { event: ContextOptions.COLLECT_FEEDBACK, appointmentId: '42' },
      'hubspot:555:1001',
    );
    expect(result).toEqual({
      received: 1,
      enqueued: 1,
      duplicates: 0,
      ignored: 0,
    });
  });

  it('reads all deals of a batch in a single request', async () => {
    const { service, hubSpotClient } = buildService();
    hubSpotClient.batchReadDeals.mockResolvedValue([
      deal('10', 'closedwon', '42'),
      deal('11', 'confirm', '43'),
    ]);

    await service.handle([
      stageChange({ eventId: 1, objectId: 10 }),
      stageChange({ eventId: 2, objectId: 11, propertyValue: 'confirm' }),
      stageChange({ eventId: 3, objectId: 10 }),
    ]);

    expect(hubSpotClient.batchReadDeals).toHaveBeenCalledTimes(1);
    expect(hubSpotClient.batchReadDeals.mock.calls[0][0]).toEqual(['10', '11']);
  });

  it('ignores other subscriptions and unmapped stages without calling HubSpot', async () => {
    const { service, hubSpotClient, eventWorkerService } = buildService();

    const result = await service.handle([
      stageChange({ subscriptionType: 'deal.creation' }),
      stageChange({ propertyName: 'amount', propertyValue: '100' }),
      stageChange({ propertyValue: 'closedlost' }),
    ]);

    expect(hubSpotClient.batchReadDeals).not.toHaveBeenCalled();
    expect(eventWorkerService.emitEvent).not.toHaveBeenCalled();
    expect(result.ignored).toBe(3);
  });

  it('skips a stale notification when the deal already moved to another stage', async () => {
    const { service, hubSpotClient, eventWorkerService } = buildService();
    hubSpotClient.batchReadDeals.mockResolvedValue([
      deal('10', 'closedlost', '42'),
    ]);

    const result = await service.handle([stageChange()]);

    expect(eventWorkerService.emitEvent).not.toHaveBeenCalled();
    expect(result.ignored).toBe(1);
  });

  it('skips deals that were deleted or have no appointment id', async () => {
    const { service, hubSpotClient, eventWorkerService } = buildService();
    hubSpotClient.batchReadDeals.mockResolvedValue([
      deal('11', 'closedwon', null),
    ]);

    const result = await service.handle([
      stageChange({ eventId: 1, objectId: 10 }),
      stageChange({ eventId: 2, objectId: 11 }),
    ]);

    expect(eventWorkerService.emitEvent).not.toHaveBeenCalled();
    expect(result.ignored).toBe(2);
  });

  it('skips deals whose appointment id is not numeric', async () => {
    const { service, hubSpotClient, eventWorkerService } = buildService();
    hubSpotClient.batchReadDeals.mockResolvedValue([
      deal('10', 'closedwon', 'APT-42'),
    ]);

    const result = await service.handle([stageChange()]);

    expect(eventWorkerService.emitEvent).not.toHaveBeenCalled();
    expect(result.ignored).toBe(1);
  });

  it.each([' 42', '42 ', '042', '0'])(
    'skips the non-canonical appointment id %p, which the rating sync could not find',
    async (appointmentId) => {
      const { service, hubSpotClient, eventWorkerService } = buildService();
      hubSpotClient.batchReadDeals.mockResolvedValue([
        deal('10', 'closedwon', appointmentId),
      ]);

      const result = await service.handle([stageChange()]);

      expect(eventWorkerService.emitEvent).not.toHaveBeenCalled();
      expect(result.ignored).toBe(1);
    },
  );

  it('skips an appointment id too large for the database, instead of failing the batch', async () => {
    const { service, hubSpotClient, eventWorkerService } = buildService();
    hubSpotClient.batchReadDeals.mockResolvedValue([
      deal('10', 'closedwon', '2147483648'),
    ]);

    const result = await service.handle([stageChange()]);

    expect(eventWorkerService.emitEvent).not.toHaveBeenCalled();
    expect(result.ignored).toBe(1);
  });

  it('uses the configured appointment id property', async () => {
    const { service, hubSpotClient, eventWorkerService } = buildService({
      HUBSPOT_APPOINTMENT_ID_PROPERTY: 'clinic_appointment_id',
    });
    hubSpotClient.batchReadDeals.mockResolvedValue([
      {
        id: '10',
        properties: { dealstage: 'closedwon', clinic_appointment_id: '7' },
      },
    ]);

    await service.handle([stageChange()]);

    expect(hubSpotClient.batchReadDeals).toHaveBeenCalledWith(
      ['10'],
      ['dealstage', 'clinic_appointment_id'],
    );
    expect(eventWorkerService.emitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: '7' }),
      'hubspot:555:1001',
    );
  });

  it('counts redeliveries recognized by their idempotency key', async () => {
    const { service, hubSpotClient, eventWorkerService } = buildService();
    hubSpotClient.batchReadDeals.mockResolvedValue([
      deal('10', 'closedwon', '42'),
    ]);
    eventWorkerService.emitEvent.mockResolvedValueOnce({
      eventId: 1,
      duplicate: true,
    });

    const result = await service.handle([stageChange({ attemptNumber: 1 })]);

    expect(result.duplicates).toBe(1);
    expect(result.enqueued).toBe(0);
  });

  it('answers 503 when HubSpot cannot be reached, so HubSpot retries later', async () => {
    const { service, hubSpotClient } = buildService();
    hubSpotClient.batchReadDeals.mockRejectedValue(new Error('timeout'));

    await expect(service.handle([stageChange()])).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('processes the rest of the batch and answers 503 when one event fails', async () => {
    const { service, hubSpotClient, eventWorkerService } = buildService();
    hubSpotClient.batchReadDeals.mockResolvedValue([
      deal('10', 'closedwon', '42'),
      deal('11', 'closedwon', '43'),
    ]);
    eventWorkerService.emitEvent
      .mockRejectedValueOnce(new Error('broker unavailable'))
      .mockResolvedValueOnce({ eventId: 2, duplicate: false });

    await expect(
      service.handle([
        stageChange({ eventId: 1, objectId: 10 }),
        stageChange({ eventId: 2, objectId: 11 }),
      ]),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(eventWorkerService.emitEvent).toHaveBeenCalledTimes(2);
  });
});
